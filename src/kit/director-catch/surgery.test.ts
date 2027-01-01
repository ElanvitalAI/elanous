import { readGraphFile } from '../../graph-v2/graph-document.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { foldedWindows } from '../../loops/trigger-ledger-read.js';
import { policiesDir } from '../ops-values/reader.js';
import { loadIncidentPolicy, readIncidents, resolve } from '../incident/index.js';
import { settleCuts, watchHeal, watchHealPolicy } from './heal.js';
import { isSurgery, operate, type SurgeryPorts } from './surgery.js';
import { CLOSURE_RULES, READS } from './live.js';
import { collectDetectableWatchLines, findUncoveredWatchLines } from './watch-coverage.js';
import { liveSurgery } from './surgery-live.js';
import { openTriggerRegistry, registerTrigger } from '../../loops/trigger-registry.js';
import { writeJsonAtomic } from '../homeostasis/ledger.js';

const file = (name: string) => readFileSync(join(policiesDir(), name), 'utf8');

test('every stop WATCH can see has a first step it takes by itself; no step touches money, secrets or permissions', () => {
  const own = new Set(['wake-writer']), keys = file('ops-values.yaml');
  const seen = [...file('../../src/kit/director-catch/live.ts').matchAll(/\bhit\('([^']+)'/g), ...file('../../src/kit/director-catch/axes.ts').matchAll(/\bhit\('([^']+)'/g)].map(m => m[1]!);
  const { recipes } = watchHealPolicy();
  expect(seen.filter(line => !recipes[line])).toEqual([]);
  expect(recipes['Fleet canary below target']).toEqual({ owner: 'RUN-DOCTOR', actions: ['recovery', 'owner-repair'] });
  for (const [line, r] of Object.entries(recipes)) {
    expect([line, isSurgery(r.actions[0]) || own.has(r.actions[0]!) || (line === 'Fleet canary below target' && r.actions[0] === 'recovery')]).toEqual([line, true]);
    for (const a of r.actions.filter(isSurgery)) {
      expect([a, /budget|usd|cost|price|secret|token|account|login|permission|delete/i.test(a)]).toEqual([a, false]);
      if (a.startsWith('wake:')) expect(readGraphFile(join(policiesDir(), `../triggers/${a.slice(5)}.yaml`)).graph_id).toBe(a.slice(5));
      else expect(keys).toContain(`  ${/^value:([^:]+):/.exec(a)![1]}:`);
    }
  }
});

test('canary recovery is dispatched once and its failed receipt is not a healthy signal', () => {
  const root = mkdtempSync(join(tmpdir(), 'canary-recovery-')), t0 = Date.UTC(2026, 11, 23);
  const calls: (readonly string[])[] = [], line = 'Fleet canary below target', ref = 'fleet-canary';
  const findings = new Map([[`${line}:${ref}`, { line, ref, evidence: 'failed probe' }]]);
  const state = () => JSON.parse(readFileSync(join(root, 'loop-agents/fed-auditor/catch/heal.json'), 'utf8')).episodes[`${line}:${ref}`];
  const tick = (now: number) => {
    writeJsonAtomic(join(root, 'loop-agents/heal/last-tick.json'), { at: new Date(now).toISOString() });
    watchHeal(root, now, findings, () => false, args => { calls.push(args); return { rc: 1, out: 'submit failed' }; }, 1000);
  };
  try {
    tick(t0);
    expect(calls).toEqual([['fail', 'submit', 'Fleet canary below target', '--kind', 'loop', '--ref', 'fleet-canary', '--by', 'FED-AUDITOR', '--evidence', 'failed probe']]);
    expect(state()).toMatchObject({ status: 'open', receipt: { rc: 1, out: 'submit failed' } });
    tick(t0 + 60_000);
    expect(calls).toHaveLength(1);
    expect(state().status).toBe('open');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a step that cannot be read or fails says so and does nothing', () => {
  const io = { wake: () => { throw Error('registry is locked'); }, value: () => 'already 8', repair: () => 'x' };
  expect(operate(io, 'wake:land-graph', 'c', 'e', 0)).toEqual({ ok: false, said: 'Error: registry is locked' });
  expect(operate(io, 'value:k', 'c', 'e', 0)).toEqual({ ok: false, said: 'unreadable step value:k' });
  expect(operate(io, 'value:f.yaml#k:8:2h', 'c', 'e', 0)).toEqual({ ok: false, said: 'f.yaml#k: already 8' });
});

test('folded windows are counted from the registry; an unreadable registry is not zero', () => {
  const root = mkdtempSync(join(tmpdir(), 'folded-'));
  try {
    expect(foldedWindows(root, '2026-12-23T00:00')).toBeNull();
    const db = openTriggerRegistry(root), add = db.query("INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at, error) VALUES (?, ?, 'live', ?, 0, ?, ?)");
    const at = (m: number) => `2026-12-23T00:0${m}:00.000Z`, full = 'coalesced: cap-deferred run_concurrency.tick_spawn: 4/4 children';
    for (const m of [1, 2, 3]) add.run('a', at(m), 'stale-skipped', at(m), full);
    add.run('b', at(1), 'stale-skipped', at(1), full); add.run('b', at(2), 'done', at(2), null); add.run('c', '2026-12-22T23:00:00.000Z', 'stale-skipped', at(1), full);
    db.close();
    expect(foldedWindows(root, '2026-12-23T00:00')).toEqual({ windows: 4, loops: 2, most: 'a 3, b 1' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a wake has its own load limit and at most two woken loops at once; a value keeps the lower limit', () => {
  const root = mkdtempSync(join(tmpdir(), 'load-'));
  try {
    const p = watchHealPolicy(), now = new Date('2026-12-23T03:00:00Z'), why = 'WATCH frees «x»', at = (load: number) => liveSurgery(root, p, 'OP', () => load);
    const db = openTriggerRegistry(root);
    for (const graphId of ['land-graph', 'judge-butler', 'rail-watch']) registerTrigger(db, { graphId, file: 'x.yaml', owner: 'OP', cron: '* * * * *', timeZone: 'UTC',
      goal: { kind: 'file-mtime', path: join(root, 'goal') }, goalDeadlineMin: 20, maxAttempts: 1, backoffSec: [60], cutoverAfter: 2, staleAfterMin: 15 }); // 출처: #52042 a stand-in trigger of this test
    db.close();
    expect([p.wake_load_max, p.wakes_at_once, p.hq_load_max]).toEqual([110, 2, 70]);
    expect(at(111).wake('land-graph', why, now)).toBe('HQ load is over 110');
    expect(at(95).value('tick-spawn.yaml#max_children', 8, now, why)).toBe('HQ load is over 70');
    expect(at(95).wake('land-graph', why, now)).toBe(true);
    expect(at(95).wake('judge-butler', why, now)).toBe(true);
    expect(at(95).wake('rail-watch', why, now)).toBe('2 woken loops have not finished');
    expect(at(95).wake('rail-watch', why, new Date(+now + 61 * 60_000))).toBe('2 woken loops have not finished'); // an hour old and still not finished: it counts
    const done = openTriggerRegistry(root);
    done.query("UPDATE graph_trigger_fires SET status = 'done' WHERE graph_id = 'judge-butler'").run(); done.close();
    expect(at(95).wake('rail-watch', why, now)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the debt is written before the step, has no age, and a value refused later is written as failed', () => {
  const root = mkdtempSync(join(tmpdir(), 'debt-')), day = 86_400_000, t0 = Date.UTC(2026, 11, 23), ref = 'graph-trigger-registry';
  const state = () => JSON.parse(readFileSync(join(root, 'loop-agents/fed-auditor/catch/heal.json'), 'utf8'));
  const seen: unknown[] = [], line = 'Loop windows folded', stop = new Map([[line, { line, ref, evidence: '5217 windows' }]]);
  const io: SurgeryPorts = { wake: () => true, value: () => { seen.push(state().cuts.map((c: { cell: null }) => c.cell)); return true; }, repair: () => { throw Error('board is locked'); } };
  const tick = (now: number, ports: SurgeryPorts) => {
    writeJsonAtomic(join(root, 'loop-agents/heal/last-tick.json'), { at: new Date(now).toISOString() });
    return watchHeal(root, now, stop, () => false, () => ({ rc: 0, out: '' }), 1, ports);
  };
  try {
    expect(tick(t0, io)).toMatchObject({ surgery: 1, surgery_without_repair: 1 });
    expect(seen).toEqual([[null]]);
    settleCuts(root, t0, [{ key: 'tick-spawn.yaml#max_children', said: 'above max' }]);
    const e = Object.values(state().episodes)[0] as { deadline: number; receipt: unknown };
    expect(e).toMatchObject({ deadline: t0, receipt: { rc: 1, out: 'tick-spawn.yaml#max_children was refused: above max' } });
    expect(state().cuts[0].ok).toBe(false);
    expect(tick(t0 + 2 * day, io)).toMatchObject({ surgery_without_repair: 1 });
    expect(tick(t0 + 2 * day + 60_000, { ...io, repair: cell => cell.id })).toMatchObject({ surgery_without_repair: 0 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an incident somebody else closed does not end the watch: that case closes and the other stop is still freed', () => {
  const root = mkdtempSync(join(tmpdir(), 'closed-')), t0 = Date.UTC(2026, 11, 23), woke: string[] = [];
  const state = () => JSON.parse(readFileSync(join(root, 'loop-agents/fed-auditor/catch/heal.json'), 'utf8')).episodes;
  const find = (line: string, ref: string) => [`${line}:${ref}`, { line, ref, evidence: 'e' }] as const;
  const io: SurgeryPorts = { wake: g => { woke.push(g); return true; }, value: () => true, repair: cell => cell.id };
  const tick = (now: number, stops: Map<string, { line: string; ref: string; evidence: string }>, healthy: string) => {
    writeJsonAtomic(join(root, 'loop-agents/heal/last-tick.json'), { at: new Date(now).toISOString() });
    return watchHeal(root, now, stops, f => f.line === healthy, () => ({ rc: 0, out: '' }), 1, io);
  };
  try {
    tick(t0, new Map([find('Main status stale', 'main')]), '');
    expect(resolve({ stateRoot: root, policy: loadIncidentPolicy().policy! }, 'watch:Main status stale:main', { by: 'TC', why: 'closed by hand' }, new Date(t0 + 60_000))).not.toBeNull();
    tick(t0 + 6 * 60_000, new Map([find('Judge line', 'x'), find('Train stalled', 'land')]), 'Main status stale');
    expect(state()['Main status stale:main'].status).toBe('closed');
    expect(state()['Train stalled:land']).toMatchObject({ status: 'open', dispatched: true });
    expect(woke).toEqual(['silence-watch-agent', 'land-graph']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a busy incident ledger holds back the one case whose recipe changed: its old step is not run, the other stop is freed', () => {
  const root = mkdtempSync(join(tmpdir(), 'busy-')), t0 = Date.UTC(2026, 11, 23), woke: string[] = [];
  const file = join(root, 'loop-agents/fed-auditor/catch/heal.json'), state = () => JSON.parse(readFileSync(file, 'utf8'));
  const stop = (line: string, ref: string) => [`${line}:${ref}`, { line, ref, evidence: 'e' }] as const;
  const tick = (now: number, stops: Map<string, { line: string; ref: string; evidence: string }>) => {
    writeJsonAtomic(join(root, 'loop-agents/heal/last-tick.json'), { at: new Date(now).toISOString() });
    return watchHeal(root, now, stops, () => false, () => ({ rc: 0, out: '' }), 1, { wake: g => { woke.push(g); return true; }, value: () => true, repair: cell => cell.id });
  };
  try {
    tick(t0, new Map([stop('Main status stale', 'main')]));
    const old = state(), e = old.episodes['Main status stale:main'];
    Object.assign(e, { owner: 'OLD-OWNER', recipe: { owner: 'OLD-OWNER', actions: ['wake:old-loop', 'wake:older-loop'] } });
    writeJsonAtomic(file, old);
    writeFileSync(join(root, 'incidents/incident.lock'), String(process.pid)); // somebody alive is writing the ledger
    tick(t0 + 6 * 60_000, new Map([stop('Main status stale', 'main'), stop('Train stalled', 'land')]));
    expect(state().episodes['Main status stale:main']).toEqual(e);
    expect(woke).toEqual(['silence-watch-agent', 'land-graph']);
    expect(state().episodes['Train stalled:land'].incidentPending).toBe(true);
    rmSync(join(root, 'incidents/incident.lock'));
    tick(t0 + 7 * 60_000, new Map([stop('Main status stale', 'main')]));
    expect(state().episodes['Train stalled:land'].incidentPending).toBeUndefined();
    expect(readIncidents({ stateRoot: root, policy: loadIncidentPolicy().policy! }).some(i => i.key === 'watch:Train stalled:land' && i.state !== 'resolved')).toBe(true);
    tick(t0 + 9 * 60_000, new Map([stop('Main status stale', 'main'), stop('Train stalled', 'land')]));
    expect(state().episodes['Main status stale:main'].owner).not.toBe('OLD-OWNER');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('every stop WATCH can name has a rule for when it is over', () => {
  const sources = ['live.ts', 'axes.ts'].map(name => ({ name, text: readFileSync(join(import.meta.dir, name), 'utf8') }));
  const named = collectDetectableWatchLines(sources);
  expect(named).toContain('Batch requeue');
  expect(named).toContain('Receipt regate spike');
  expect(named).toContain('Stale cells awaiting dispatch');
  expect(named).toContain('PR inventory below target');
  expect(findUncoveredWatchLines(sources, CLOSURE_RULES)).toEqual([]);

  // Unrelated string matches (`h.line === '...'`), `dispatch` hits, and nonliteral pushes without a registered rule must fail coverage.
  const synthetic = [
    { name: 'live.ts', text: sources[0]!.text + "\nif (false) { const x = (h: { line: string }) => h.line === 'Unruled dispatch fault'; hit('Unruled dispatch fault', 'dispatch', 'e'); }\n" },
    { name: 'axes.ts', text: sources[1]!.text + "\nif (false) active.push('Unruled axis fault:ref');\n" },
  ];
  expect(findUncoveredWatchLines(synthetic, CLOSURE_RULES)).toEqual(['Unruled dispatch fault', 'Unruled axis fault']);
});
