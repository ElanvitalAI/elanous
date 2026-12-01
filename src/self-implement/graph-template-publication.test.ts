import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { GraphPublicationJournalError, publishGraphTemplate, recordGraphPromotionEvidence, recoverGraphPublications, rollbackPublishedGraphTemplate, type GraphPromotionEvidenceInput } from './graph-template-publication.js';
import { parseGraphTemplateSource } from './graph-template-promotion.js';
import { graphVersionHash } from './graph-yaml.js';
import type { CapLevel } from '../graph-runner/cap-inherit.js';

const STEWARD = 'loop:template-steward@1';
function v2(opts: { version?: string; cap?: string; scope?: 'run' | 'template'; ref?: string } = {}): string {
  return [
    'apiVersion: elanous.dev/graph/v2',
    `graph: { id: cap-sim, version: ${opts.version ?? '1.0.0'}, layer: unit, purpose: simulation }`,
    ...(opts.cap === undefined ? [] : [`cap: ${opts.cap}`]),
    'supervisors:',
    `  - { ref: "${opts.ref ?? STEWARD}", role: primary, scope: ${opts.scope ?? 'template'}, authority: [repair] }`,
    'entry: probe', 'nodes:',
    '  - { id: probe, type: store, requires: store.read@1, with: { op: list, collection: scraps } }',
    'edges:', '  - { from: probe, on: outcome, map: { ok: done } }',
    'terminal: [done]', '',
  ].join('\n');
}
const source = v2({ cap: 'L3' });
const candidate = v2({ cap: 'L3', version: '2.0.0' });
const hashOf = (text: string) => { const t = parseGraphTemplateSource(text).template; if (!t) throw new Error('fixture does not parse'); return graphVersionHash(t); };
const NOW = new Date('2026-12-01T00:00:00Z');
const POLICY = { maxAgeMs: 7 * 24 * 3_600_000 };
function scored(runId: string, over: Partial<GraphPromotionEvidenceInput> = {}): GraphPromotionEvidenceInput {
  return { runId, graphId: 'cap-sim', candidateGraphHash: hashOf(candidate), kpi: 0.9, baselineKpi: 0.7,
    replay: { passed: true, runs: 5 }, backtest: { passed: true, samples: 30 }, producer: 'SIM-SCORER', ...over };
}
function fixture(text = source) {
  const root = mkdtempSync(join(tmpdir(), 'graph-publication-'));
  const path = join(root, 'template.yaml'); writeFileSync(path, text);
  return { root, path };
}
const journal = (root: string) => readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
const publish = (root: string, path: string, over: Record<string, unknown> = {}) =>
  publishGraphTemplate({ root, path, candidateSource: candidate, reason: 'sim', evidenceRunIds: ['run-1'], supervisorRef: STEWARD, now: NOW, policy: POLICY, ...over });

test('fixtures parse as v2 with an L3 cap and a template-scope primary supervisor', () => {
  const t = parseGraphTemplateSource(source).template!;
  expect(t.v2?.cap).toBe('L3');
  expect(t.supervisors?.[0]).toMatchObject({ ref: STEWARD, role: 'primary', scope: 'template' });
  expect(hashOf(candidate)).not.toBe(hashOf(source));
});

test('recorded, candidate-bound evidence publishes and rolls back with a journal row per action', () => {
  const { root, path } = fixture();
  recordGraphPromotionEvidence(root, scored('run-1'), NOW);
  const promotion = publish(root, path);
  expect(readFileSync(path, 'utf8')).toBe(candidate);
  rollbackPublishedGraphTemplate({ root, path, promotion, supervisorRef: STEWARD });
  expect(readFileSync(path, 'utf8')).toBe(source);
  const events = journal(root);
  expect(events.map(e => [e.phase, e.operation])).toEqual([['intent', 'promote'], ['committed', undefined], ['intent', 'rollback'], ['committed', undefined]]);
  expect(events[0]).toMatchObject({ supervisorRef: STEWARD, effectiveCap: 3, evidence: { runIds: ['run-1'], records: [{ runId: 'run-1', kpi: 0.9, baselineKpi: 0.7 }] } });
  expect(events[0].evidence.records[0].sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(events[2].evidence).toEqual(events[0].evidence);
});

test('forged evidence: a run id with no recorded score never publishes (JUD forgery sim)', () => {
  const { root, path } = fixture();
  expect(() => publish(root, path, { evidenceRunIds: ['nonexistent-forged-run'] })).toThrow('no recorded evidence');
  expect(readFileSync(path, 'utf8')).toBe(source);
  expect(existsSync(join(root, 'graph-supervisors/actions.jsonl'))).toBe(false);
});

test('evidence for another candidate, graph, failing score, stale or future record is refused', () => {
  const cases: [string, Partial<GraphPromotionEvidenceInput>, Date | undefined][] = [
    ['other-candidate', { candidateGraphHash: hashOf(source) }, undefined],
    ['other-graph', { graphId: 'research-loop' }, undefined],
    ['no-gain', { kpi: 0.7 }, undefined],
    ['replay-fail', { replay: { passed: false, runs: 5 } }, undefined],
    ['backtest-fail', { backtest: { passed: false, samples: 30 } }, undefined],
    ['stale', {}, new Date(NOW.getTime() - 8 * 24 * 3_600_000)],
    ['future', {}, new Date(NOW.getTime() + 3_600_000)],
  ];
  for (const [runId, over, at] of cases) {
    const { root, path } = fixture();
    recordGraphPromotionEvidence(root, scored(runId, over), at ?? NOW);
    expect(() => publish(root, path, { evidenceRunIds: [runId] })).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(source);
  }
});

test('publication without an explicit freshness policy is refused', () => {
  const { root, path } = fixture();
  recordGraphPromotionEvidence(root, scored('run-1'), NOW);
  for (const policy of [undefined, {}, { maxAgeMs: 0 }, { maxAgeMs: NaN }])
    expect(() => publish(root, path, { policy })).toThrow('freshness policy');
  expect(readFileSync(path, 'utf8')).toBe(source);
});

test('an evidence record is written once and its producer input is checked', () => {
  const { root } = fixture();
  recordGraphPromotionEvidence(root, scored('run-1'), NOW);
  expect(() => recordGraphPromotionEvidence(root, scored('run-1', { kpi: 99 }), NOW)).toThrow();
  expect(() => recordGraphPromotionEvidence(root, scored('../escape'), NOW)).toThrow('invalid evidence run id');
  expect(() => recordGraphPromotionEvidence(root, scored('nan', { kpi: NaN }), NOW)).toThrow();
  expect(() => recordGraphPromotionEvidence(root, scored('no-replay', { replay: { passed: true, runs: 0 } }), NOW)).toThrow();
});

test('the cap comes from the template: undeclared, lower, inherited-lower and run-scope supervisors cannot publish', () => {
  const refusals: [string, Record<string, unknown>][] = [
    [v2(), {}],                                   // unit layer default L0
    [v2({ cap: 'L2' }), {}],
    [source, { inheritedCap: 2 as CapLevel }],    // parent lowers it
    [v2({ cap: 'L3', scope: 'run' }), {}],        // ARG run-scope supervisor holds no template authority
    [source, { supervisorRef: 'loop:intruder@1' }],
  ];
  for (const [text, over] of refusals) {
    const { root, path } = fixture(text);
    recordGraphPromotionEvidence(root, scored('run-1'), NOW);
    expect(() => publish(root, path, over)).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(text);
  }
});

test('inherited caps: effective = min(parent, own) and only L3 publishes', () => {
  for (const parent of [0, 1, 2, 3] as CapLevel[]) for (const own of [0, 1, 2, 3]) {
    const { root, path } = fixture(v2({ cap: `L${own}` }));
    recordGraphPromotionEvidence(root, { ...scored('run-1'), candidateGraphHash: hashOf(v2({ cap: `L${own}`, version: '2.0.0' })) }, NOW);
    const attempt = () => publish(root, path, { inheritedCap: parent, candidateSource: v2({ cap: `L${own}`, version: '2.0.0' }) });
    if (Math.min(parent, own) === 3) expect(attempt).not.toThrow();
    else expect(attempt).toThrow(`effective L${Math.min(parent, own)}`);
  }
});

test('a candidate may not raise its own cap, drop it, or hand template authority to another supervisor', () => {
  const { root, path } = fixture(v2({ cap: 'L3' }));
  for (const bad of [v2({ version: '2.0.0' }), v2({ cap: 'L3', version: '2.0.0', ref: 'loop:intruder@1' })]) {
    recordGraphPromotionEvidence(root, { ...scored(`run-${hashOf(bad).slice(0, 8)}`), candidateGraphHash: hashOf(bad) }, NOW);
    expect(() => publish(root, path, { candidateSource: bad, evidenceRunIds: [`run-${hashOf(bad).slice(0, 8)}`] })).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(v2({ cap: 'L3' }));
  }
  // An L2 template whose candidate declares L3 (self-raise) is refused before any write.
  const low = fixture(v2({ cap: 'L2' }));
  const raised = v2({ cap: 'L3', version: '2.0.0' });
  recordGraphPromotionEvidence(low.root, scored('run-1'), NOW);
  expect(() => publish(low.root, low.path, { candidateSource: raised })).toThrow('L3');
  expect(readFileSync(low.path, 'utf8')).toBe(v2({ cap: 'L2' }));
});

test('rollback needs the same authority and a journaled publication', () => {
  const { root, path } = fixture();
  recordGraphPromotionEvidence(root, scored('run-1'), NOW);
  const promotion = publish(root, path);
  expect(() => rollbackPublishedGraphTemplate({ root, path, promotion, supervisorRef: STEWARD, inheritedCap: 2 })).toThrow('L3');
  expect(() => rollbackPublishedGraphTemplate({ root, path, promotion, supervisorRef: 'loop:intruder@1' })).toThrow();
  const other = fixture(candidate);
  expect(() => rollbackPublishedGraphTemplate({ root: other.root, path: other.path, promotion, supervisorRef: STEWARD })).toThrow('no journaled publication');
  expect(readFileSync(path, 'utf8')).toBe(candidate);
});

test('recovers journal failure after publication and rejects a stale rollback', () => {
  const { root, path } = fixture();
  recordGraphPromotionEvidence(root, scored('run-1'), NOW);
  expect(() => publish(root, path, { injectAfterPublication: () => { throw new Error('injected ledger failure'); } })).toThrow('injected ledger failure');
  expect(readFileSync(path, 'utf8')).toBe(candidate);
  recoverGraphPublications(root); recoverGraphPublications(root);
  const events = journal(root);
  expect(events.map(e => e.phase)).toEqual(['intent', 'committed']);
  writeFileSync(path, candidate + '\n# unrelated edit\n');
  expect(() => rollbackPublishedGraphTemplate({ root, path, promotion: events[0].promotion, supervisorRef: STEWARD })).toThrow('changed');
});

test('actual ledger append failure after publication is reconciled by a restarted process', () => {
  const { root, path } = fixture();
  recordGraphPromotionEvidence(root, scored('run-1'), NOW);
  const file = join(root, 'graph-supervisors/actions.jsonl');
  const saved = `${file}.saved`;
  expect(() => publish(root, path, { injectAfterPublication: () => { renameSync(file, saved); mkdirSync(file); } })).toThrow();
  expect(readFileSync(path, 'utf8')).toBe(candidate);
  rmdirSync(file);
  renameSync(saved, file);
  const modulePath = new URL('./graph-template-publication.ts', import.meta.url).pathname;
  const child = spawnSync(process.execPath, ['-e', `import { recoverGraphPublications } from ${JSON.stringify(modulePath)}; recoverGraphPublications(${JSON.stringify(root)});`], { encoding: 'utf8' });
  expect(child.status).toBe(0);
  expect(journal(root).map(event => event.phase)).toEqual(['intent', 'committed']);
});

test('restart recovers a process killed after publication while holding the lock', () => {
  const { root, path } = fixture();
  recordGraphPromotionEvidence(root, scored('run-1'), NOW);
  const modulePath = new URL('./graph-template-publication.ts', import.meta.url).pathname;
  const child = spawnSync(process.execPath, ['-e', `
    import { publishGraphTemplate } from ${JSON.stringify(modulePath)};
    publishGraphTemplate({ root: ${JSON.stringify(root)}, path: ${JSON.stringify(path)},
      candidateSource: ${JSON.stringify(candidate)}, reason: 'crash', evidenceRunIds: ['run-1'],
      supervisorRef: ${JSON.stringify(STEWARD)}, now: new Date(${JSON.stringify(NOW.toISOString())}), policy: ${JSON.stringify(POLICY)},
      injectAfterPublication: () => process.kill(process.pid, 'SIGKILL') });
  `], { encoding: 'utf8' });
  expect(child.signal).toBe('SIGKILL');
  expect(readFileSync(path, 'utf8')).toBe(candidate);
  recoverGraphPublications(root);
  expect(journal(root).map(event => event.phase)).toEqual(['intent', 'committed']);
});

// ── GRAPH-CAP-ENFORCE-ARG-TEMPLATE failure paths: one `GRAPH-CAP {json}` line per step for the raw log ──
const V1 = parseGraphTemplateSource(source).template?.version; // the fixture's current version (`source`)
const V2 = parseGraphTemplateSource(candidate).template?.version; // the fixture's candidate version (`candidate`)
const READ_ONLY = 0o444; // 출처: 내부 문서 `GRAPH-CAP-PROMOTION-SIM-BOUNDARY` — read-only ledger file injects an append failure
const WRITABLE = 0o644; // 출처: 내부 문서 `GRAPH-CAP-PROMOTION-SIM-BOUNDARY` — restore the ledger file after the injection
const versionOf = (path: string) => parseGraphTemplateSource(readFileSync(path, 'utf8')).template?.version;
const rows = (root: string) => !existsSync(join(root, 'graph-supervisors/actions.jsonl')) ? [] :
  readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    .map(e => e.operation ? `${e.phase}:${e.operation}` : e.phase);
function step(action: string, root: string, path: string, versionBefore: unknown, error?: unknown) {
  const line = { action, versionBefore, versionAfter: versionOf(path), ledger: rows(root),
    error: error === undefined ? null : error instanceof GraphPublicationJournalError
      ? { name: error.name, published: error.published, operation: error.operation, message: error.message }
      : (error as Error).message };
  console.log(`GRAPH-CAP ${JSON.stringify(line)}`);
  return line;
}
function caught(fn: () => unknown): unknown { try { fn(); } catch (error) { return error; } throw new Error('expected a refusal'); }
const MODULE = new URL('./graph-template-publication.ts', import.meta.url).pathname;
const PROMOTION = new URL('./graph-template-promotion.ts', import.meta.url).pathname;
/** A fresh process (the restart): recover, optionally act, and print what it sees. */
function restarted(root: string, path: string, body = '') {
  const child = spawnSync(process.execPath, ['-e', `
    import { readFileSync } from 'node:fs';
    import { recoverGraphPublications, rollbackPublishedGraphTemplate } from ${JSON.stringify(MODULE)};
    import { parseGraphTemplateSource } from ${JSON.stringify(PROMOTION)};
    const root = ${JSON.stringify(root)}, path = ${JSON.stringify(path)};
    const version = () => parseGraphTemplateSource(readFileSync(path, 'utf8')).template?.version;
    const ledger = () => readFileSync(root + '/graph-supervisors/actions.jsonl', 'utf8').trim().split('\\n').map(l => JSON.parse(l));
    recoverGraphPublications(root);
    const versionAtRestart = version();
    ${body}
    console.log('GRAPH-CAP ' + JSON.stringify({ action: 'restart', pid: process.pid, versionAtRestart, versionAfter: version(),
      ledger: ledger().map(e => e.operation ? e.phase + ':' + e.operation : e.phase) }));
  `], { encoding: 'utf8' });
  if (child.status !== 0) throw new Error(`restarted process failed: ${child.stderr}`); // 출처: #41107 — process exit code success
  const line = child.stdout.trim().split('\n').find(l => l.startsWith('GRAPH-CAP '))!;
  console.log(line);
  return JSON.parse(line.slice('GRAPH-CAP '.length));
}

test('FAIL-PATH ledger intent write fails: nothing is published and the error says so', () => {
  const { root, path } = fixture();
  recordGraphPromotionEvidence(root, scored('run-1'), NOW); // 출처: #41107 — the fixture's recorded evidence run id
  const file = join(root, 'graph-supervisors/actions.jsonl');
  writeFileSync(file, ''); chmodSync(file, READ_ONLY);
  const error = caught(() => publish(root, path));
  chmodSync(file, WRITABLE);
  const line = step('publish:ledger-intent-write-fails', root, path, V1, error);
  expect(error).toBeInstanceOf(GraphPublicationJournalError);
  expect(line.error).toMatchObject({ published: false, operation: 'promote' });
  expect(line.versionAfter).toBe(V1);
  expect(readFileSync(path, 'utf8')).toBe(source);
  expect(line.ledger).toEqual([]);
  publish(root, path);
  const retry = step('publish:retry-after-ledger-restored', root, path, V1);
  expect(retry.error).toBeNull();
  expect(retry.versionAfter).toBe(V2);
  expect(retry.ledger).toEqual(['intent:promote', 'committed']);
});

test('FAIL-PATH ledger commit write fails after publication, then a restart reconciles and reads the current version', () => {
  const { root, path } = fixture();
  recordGraphPromotionEvidence(root, scored('run-1'), NOW); // 출처: #41107 — the fixture's recorded evidence run id
  const file = join(root, 'graph-supervisors/actions.jsonl');
  const saved = `${file}.saved`;
  // Real append failure: the intent row lands, then the ledger path becomes a directory before the commit row.
  const error = caught(() => publish(root, path, { injectAfterPublication: () => { renameSync(file, saved); mkdirSync(file); } }));
  rmdirSync(file); renameSync(saved, file);
  const line = step('publish:ledger-commit-write-fails', root, path, V1, error);
  expect(error).toBeInstanceOf(GraphPublicationJournalError);
  expect(line.error).toMatchObject({ published: true, operation: 'promote' });
  expect((error as GraphPublicationJournalError).intentId).toBe(journal(root)[0].id); // 출처: #41107 — first ledger row is the intent
  expect(line.versionAfter).toBe(V2);
  expect(line.ledger).toEqual(['intent:promote']);
  const after = restarted(root, path);
  expect(after).toMatchObject({ action: 'restart', versionAtRestart: V2, versionAfter: V2, ledger: ['intent:promote', 'committed'] });
  expect(after.pid).not.toBe(process.pid);
});

test('FAIL-PATH restart after publication: the new process sees the published version, its ledger rows, and can roll back', () => {
  const { root, path } = fixture();
  recordGraphPromotionEvidence(root, scored('run-1'), NOW); // 출처: #41107 — the fixture's recorded evidence run id
  publish(root, path);
  const published = step('publish', root, path, V1);
  expect(published).toMatchObject({ versionAfter: V2, ledger: ['intent:promote', 'committed'], error: null });
  const viewed = restarted(root, path);
  expect(viewed).toMatchObject({ versionAtRestart: V2, versionAfter: V2, ledger: ['intent:promote', 'committed'] });
  const rolled = restarted(root, path, `
    const promotion = ledger().find(e => e.phase === 'intent' && e.operation === 'promote').promotion;
    rollbackPublishedGraphTemplate({ root, path, promotion, supervisorRef: ${JSON.stringify(STEWARD)} });`);
  expect(rolled).toMatchObject({ versionAtRestart: V2, versionAfter: V1, ledger: ['intent:promote', 'committed', 'intent:rollback', 'committed'] });
  expect(readFileSync(path, 'utf8')).toBe(source);
  expect(journal(root).find(e => e.operation === 'rollback').evidence).toEqual(journal(root)[0].evidence); // 출처: #41107 — first ledger row is the promote intent
});

test('EDGE empty score input: no run ids and an empty KPI are refused before any ledger row', () => {
  const { root, path } = fixture();
  const noRuns = step('publish:empty-evidence-run-ids', root, path, V1, caught(() => publish(root, path, { evidenceRunIds: [] })));
  expect(noRuns.error).toContain('unique nonempty evidence run IDs');
  const emptyKpi = step('record-evidence:empty-kpi', root, path, V1,
    caught(() => recordGraphPromotionEvidence(root, scored('run-empty', { kpi: undefined as unknown as number }), NOW)));
  expect(emptyKpi.error).toBe('evidence KPI and baseline must be finite');
  expect(existsSync(join(root, 'graph-supervisors/evidence/run-empty.json'))).toBe(false);
  expect(readFileSync(path, 'utf8')).toBe(source);
  expect(rows(root)).toEqual([]);
});

test('EDGE concurrent promotion: a live lock holder blocks the second writer, and the same candidate publishes once', () => {
  const { root, path } = fixture();
  recordGraphPromotionEvidence(root, scored('run-1'), NOW); // 출처: #41107 — the fixture's recorded evidence run id
  const lock = join(root, 'graph-supervisors/publication.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ host: hostname(), pid: process.pid }));
  const blocked = step('publish:lock-held-by-live-writer', root, path, V1, caught(() => publish(root, path)));
  expect(blocked.error).toBe('publication lock owner is alive');
  expect(blocked).toMatchObject({ versionAfter: V1, ledger: [] });
  rmSync(lock, { recursive: true });
  publish(root, path);
  const second = step('publish:same-candidate-again', root, path, V2, caught(() => publish(root, path)));
  expect(second.error).toContain('candidate version must increase');
  expect(second).toMatchObject({ versionAfter: V2, ledger: ['intent:promote', 'committed'] });
});
