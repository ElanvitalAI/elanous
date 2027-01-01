import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { agentHome } from '../../loop-agent/memory.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { checkCoreEdgeProof } from '../principles-lint/core-edge-proof.js';
import { loadFleetDecomposePolicy, parseCellText, sizeGoal } from '../../worker/fleet-decompose.js';
import { convergeEvents, loadMemoryPolicy, readMemory, recall, recordMemory, recordReResolve, reinforce, rememberTreatment, rememberReResolve, suggestReResolveEdges, type CaseTreatmentEvent } from './memory-ledger.js';
import type { AntigenSignature } from './types.js';

test('re-resolve memory suggests the learned prerequisite only for the same path', () => {
  const root = mkdtempSync(join(tmpdir(), 're-resolve-memory-'));
  try {
    const path = 'src/kit/elan-progenitor/browser-progenitor.ts';
    recordMemory(rememberReResolve({ path, reason: 'hidden prerequisite', suggestion: 'prerequisite prepare needed', at }), root);
    recordMemory(rememberReResolve({ path, reason: 'new edge', suggestion: 'edge discovered', at }), root);
    recordMemory(rememberReResolve({ path, reason: 'core misjudged', suggestion: 'core needs revision', at }), root);
    expect(suggestReResolveEdges([path], readMemory(root))).toEqual(['prerequisite prepare needed', 'edge discovered', 'core needs revision']);
    expect(suggestReResolveEdges(['src/unrelated.ts'], readMemory(root))).toEqual([]);
    const prior = getElanousConfigDirOverride();
    try {
      setElanousConfigDir(root, 'programmatic');
      const goal = { subject: 'goal' as const, id: 'NEXT', evidenceTags: [], targetPaths: [path] };
      const suggestions = ['prerequisite prepare needed', 'edge discovered', 'core needs revision'];
      expect(checkCoreEdgeProof('goal', goal).suggestions).toEqual(expect.arrayContaining(suggestions));
      expect(checkCoreEdgeProof('goal', { ...goal, targetPaths: ['src/unrelated.ts'] }).suggestions).not.toContain('prerequisite prepare needed');
      const policy = loadFleetDecomposePolicy();
      const size = (file: string) => sizeGoal({ goal: { id: 'NEXT', goal: 'goal', files: [file] }, parsed: parseCellText('goal', policy), files: [file], radiusFiles: 0, pastFailures: 0 }, policy);
      expect(size(path).memory_suggestions).toEqual(suggestions);
      const unrelatedGoal = { ...goal, targetPaths: ['src/unrelated.ts'] };
      const withMemory = { lint: checkCoreEdgeProof('goal', unrelatedGoal), size: size('src/unrelated.ts') };
      setElanousConfigDir(join(root, 'empty'), 'programmatic');
      expect(withMemory).toEqual({ lint: checkCoreEdgeProof('goal', unrelatedGoal), size: size('src/unrelated.ts') });
    } finally {
      resetElanousConfigDir();
      if (prior) setElanousConfigDir(prior, 'programmatic');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('recordReResolve persists valid findings and rejects invalid findings without writing', () => {
  const root = mkdtempSync(join(tmpdir(), 're-resolve-record-'));
  try {
    const finding = { path: 'src/kit/elan-progenitor/browser-progenitor.ts', reason: 'hidden prerequisite' as const, suggestion: 'prerequisite prepare needed', at: '2026-12-07T00:00:00Z' };
    expect(recordReResolve(finding, root)).toEqual({
      kind: 'b-memory', key: `edge-pattern:${finding.path}`, at: finding.at,
      body: { type: 'edge-pattern', path: finding.path, reason: finding.reason, suggestion: finding.suggestion },
    });
    expect(() => recordReResolve({ ...finding, path: ' ' }, root)).toThrow('Invalid re-resolve memory');
    expect(readMemory(root)).toHaveLength(1);
    expect(suggestReResolveEdges([finding.path], readMemory(root))).toEqual(['prerequisite prepare needed']);
    expect(suggestReResolveEdges(['src/unrelated.ts'], readMemory(root))).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const signature: AntigenSignature = { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: 'car-17' };
const key = 'queue:car-left-queue:unloaded';
const treatment = { action: 'requeue', target: 'car-17', undo: 'drop-row' };
const at = '2026-12-07T00:00:00Z';
const verified = 'abcdabcdabcdabcdabcdabcdabcdabcdabcdabcd';
const seed = { signature, treatment, reason: 'The car left the queue without a landing receipt' };

test('first treatment, recurring signature, variant and two false positives through the same ledger', () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-scene-'));
  const policy = loadMemoryPolicy();
  const now = Date.parse('2026-12-08T00:00:00Z');
  const look = (input = signature) => recall(input, readMemory(root), policy, now);
  try {
    expect(look()).toEqual({ kind: 'miss' });
    recordMemory(rememberTreatment({ ...seed, simReplaySha: verified }, { at, eventId: 'requeue-17', result: 'success' }), root);
    expect(readMemory(root)).toMatchObject([{ kind: 't-memory', key: 'queue:car-left-queue:unloaded', at }]);
    expect(look({ ...signature, target: 'car-21' })).toMatchObject({
      kind: 'hit', row: { body: { grade: 'auto', successRate: 1, lastSuccess: '2026-12-07T00:00:00Z' } },
    });
    expect(look({ ...signature, cause: 'serve-restart' })).toMatchObject({ kind: 'partial', row: { key } });
    expect(look({ ...signature, zone: 'host' })).toEqual({ kind: 'miss' });

    const first = reinforce(key, { at: '2026-12-07T01:00:00Z', eventId: 'normal-1', result: 'false-positive' });
    recordMemory(first, root);
    recordMemory(first, root);
    expect(look()).toMatchObject({ kind: 'hit', row: { body: { grade: 'owner-confirm', successRate: 0.5, falsePositives: 1 } } });
    recordMemory(reinforce(key, { at: '2026-12-07T02:00:00Z', eventId: 'normal-2', result: 'false-positive' }), root);
    // Source: #43751 §4.5. The scene records one success and two distinct false positives.
    expect(look()).toMatchObject({ kind: 'hit', row: { body: { grade: 'signal-only', falsePositives: 2, attempts: 3 } } });

    for (const kind of ['b-memory', 'treg-rule', 'hitl-answer'] as const) recordMemory({ kind, key, at, body: {} }, root);
    expect(readMemory(root).map(row => row.kind)).toEqual([
      't-memory', 't-memory', 't-memory', 't-memory', 'b-memory', 'treg-rule', 'hitl-answer',
    ]);
    const raw = readFileSync(join(agentHome(root, 'guardian'), 'immune', 'memory.jsonl'), 'utf8');
    expect(raw.trimEnd().split('\n')).toHaveLength(7);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('reinforcement, undo, dormancy and verification gate use synthetic times', () => {
  const policy = loadMemoryPolicy();
  const later = '2026-12-07T03:00:00Z';
  const now = Date.parse(later);
  const first = { at, eventId: 'first', result: 'success' } as const;
  const failure = reinforce(key, { at: '2026-12-07T01:00:00Z', eventId: 'failure', result: 'failure' });
  const undo = reinforce(key, { at: '2026-12-07T02:00:00Z', eventId: 'undo', result: 'undo' });
  const success = reinforce(key, { at: later, eventId: 'retry', result: 'success' });

  const rows = [rememberTreatment(seed, first), failure, undo];
  expect(recall(signature, rows, policy, now)).toMatchObject({
    kind: 'hit', row: { body: { successRate: 1 / 3, grade: 'owner-confirm', lastSuccess: at } },
  });
  expect(recall(signature, [...rows, success], policy, now)).toMatchObject({
    kind: 'hit', row: { body: { successRate: 0.5, grade: 'owner-confirm', lastSuccess: later } },
  });
  expect(recall(signature, [rows[0]], policy, now)).toMatchObject({
    kind: 'hit', row: { body: { successRate: 1, grade: 'owner-confirm' } },
  });
  const verifiedRow = rememberTreatment({ ...seed, simReplaySha: verified }, first);
  expect(recall(signature, [verifiedRow, failure], policy, now))
    .toMatchObject({ kind: 'hit', row: { body: { grade: 'owner-confirm', successRate: 0.5 } } });
  expect(recall(signature, [verifiedRow, failure], { ...policy, auto_min_success: 0.5 }, now))
    .toMatchObject({ kind: 'hit', row: { body: { grade: 'owner-confirm' } } });
  expect(recall(signature, [rows[0]], { ...policy, auto_needs_sim_replay: false }, now))
    .toMatchObject({ kind: 'hit', row: { body: { grade: 'owner-confirm' } } });
  expect(recall(signature, [verifiedRow], policy, Date.parse('2027-03-07T00:00:00Z'))).toEqual({ kind: 'miss' });
  expect(recall(signature, [verifiedRow, undo], { ...policy, auto_min_success: 0.5 }, now))
    .toMatchObject({ kind: 'hit', row: { body: { grade: 'owner-confirm' } } });
});

test('variant recall selects the strongest active memory', () => {
  const first = { at, eventId: 'first', result: 'success' } as const;
  const preferred = rememberTreatment({ ...seed, simReplaySha: verified }, first);
  const other = rememberTreatment({ ...seed, signature: { ...signature, cause: 'no-receipt' } }, first);
  expect(recall({ ...signature, cause: 'serve-restart' }, [other, preferred], loadMemoryPolicy(), Date.parse(at)))
    .toMatchObject({ kind: 'partial', row: { key: 'queue:car-left-queue:unloaded' } });
});

test('unverified successes cannot promote either treatment to auto', () => {
  const alternative = { ...treatment, action: 'rebuild-queue' };
  const later = '2026-12-07T01:00:00Z';
  const events: CaseTreatmentEvent[] = [
    { signature, treatment, at, outcome: 'success', simReplaySha: verified },
    { signature, treatment, at: later, outcome: 'failure' },
    ...Array.from({ length: 12 }, (_, index): CaseTreatmentEvent => ({
      signature, treatment: alternative, at: later, outcome: 'success', eventId: `alternative-${index}`,
    })),
  ];
  const policy = loadMemoryPolicy();
  const now = Date.parse(later);
  expect(recall(signature, convergeEvents([events[0], ...events.slice(2)], []), policy, now)).toMatchObject({
    kind: 'hit', row: { body: { treatment, grade: 'auto', attempts: 1, lastSuccess: at } },
  });
  const hit = recall(signature, convergeEvents(events, []), policy, now);
  expect(hit).toMatchObject({
    kind: 'hit', row: { body: { treatment: alternative, grade: 'owner-confirm', attempts: 12, lastSuccess: later } },
  });
  expect(hit.kind === 'hit' && hit.row.body.simReplaySha).toBeUndefined();
});

test('failures stay with the treatment that used a different undo', () => {
  const alternative = { ...treatment, undo: 'restore-snapshot' };
  const later = '2026-12-07T01:00:00Z';
  const rows = convergeEvents([
    { signature, treatment, at, outcome: 'success', simReplaySha: verified },
    { signature, treatment: alternative, at: later, outcome: 'success', simReplaySha: verified },
    { signature, treatment, at: later, outcome: 'failure' },
    { signature, treatment, at: later, outcome: 'false-positive' },
    { signature, treatment, at: later, outcome: 'undo' },
  ], []);
  expect(recall(signature, rows, loadMemoryPolicy(), Date.parse(later))).toMatchObject({
    kind: 'hit', row: { body: { treatment: alternative, grade: 'auto', successRate: 1, attempts: 1, falsePositives: 0 } },
  });
});

test('fleet receipts converge without writing and replay produces no rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-fleet-'));
  try {
    const fleet = [mkdtempSync(join(root, 'cell-')), mkdtempSync(join(root, 'cell-'))];
    const events: CaseTreatmentEvent[] = fleet.map((host, index) => {
      const target = `car-${index}`;
      return {
        signature: { ...signature, target }, treatment: { ...treatment, target },
        outcome: index === 0 ? 'success' : 'failure', at, eventId: `${host}:case-1`,
      };
    });
    const rows = convergeEvents([...events, events[0]], readMemory(root));
    expect(rows.map(row => row.body.result)).toEqual(['success', 'failure']);
    expect(convergeEvents(events, rows)).toEqual([]);
    expect(convergeEvents(events, rows.slice(0, 1))).toEqual(rows.slice(1));
    expect(recall(signature, rows, loadMemoryPolicy(), Date.parse(at))).toMatchObject({
      kind: 'hit', row: { body: { attempts: 2, successRate: 0.5 } },
    });
    for (const location of [root, ...fleet]) expect(readMemory(location)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('immune.yaml is required and malformed memory policy is surfaced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'immune-policy-'));
  try {
    writeFileSync(join(dir, 'immune-memory.yaml'),
      'memory: { auto_min_success: 0.8, false_positive_demote: 2, idle_dormant_d: 90, auto_needs_sim_replay: true }');
    expect(() => loadMemoryPolicy(dir)).toThrow('ENOENT');
    writeFileSync(join(dir, 'immune.yaml'),
      'memory: { auto_min_success: 0.95, false_positive_demote: 3, idle_dormant_d: 60, auto_needs_sim_replay: true }');
    expect(loadMemoryPolicy(dir).auto_min_success).toBe(0.95);
    writeFileSync(join(dir, 'immune.yaml'), 'memory: {}');
    expect(() => loadMemoryPolicy(dir)).toThrow('Invalid immune memory policy');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('only recordMemory owns the immune ledger path and append operation', () => {
  // Text scan for the same-line ledger path, known write calls/imports and recordMemory callers.
  // Split paths, indirect calls and other write APIs can escape it.
  const src = resolve(import.meta.dir, '../..');
  const files = new Bun.Glob('**/*.{ts,js}');
  const owners = [...files.scanSync({ cwd: src })].filter(file => {
    if (/\.(?:test|spec)\./.test(file)) return false;
    const code = readFileSync(join(src, file), 'utf8');
    return /immune[^\n]*memory\.jsonl/.test(code);
  });
  // The drill reports the path, supervisor stats reads the ledger via readMemory,
  // and the loop scene names it in a failure message. None writes it.
  expect(owners.sort()).toEqual(['kit/chaos-drill/doors.ts', 'kit/immune/memory-ledger.ts',
    'rtcu/supervisor-stats.ts', 'ux-sim/sim-world/loop/trigger-memo-skip-hides-failure.ts']);
  const owner = 'kit/immune/memory-ledger.ts';
  const code = readFileSync(join(src, owner), 'utf8');
  const writer = code.match(/export function recordMemory\([^\n]*\{\n([\s\S]*?)\n\}/)?.[1];
  expect(writer?.match(/appendFileSync\(/g)).toEqual(['appendFileSync(']);
  expect(code.match(/\b(?:appendFileSync|writeFileSync|writeFile|appendFile|Bun\.write)\(/g)).toEqual(['appendFileSync(']);
  const otherWriters = [...files.scanSync({ cwd: join(src, 'kit/immune') })].filter(file => {
    if (file === 'memory-ledger.ts' || /\.(?:test|spec)\./.test(file)) return false;
    const source = readFileSync(join(src, 'kit/immune', file), 'utf8');
    return /\bimport\s*\{[^}]*\b(?:appendFile(?:Sync)?|writeFile(?:Sync)?|createWriteStream|write(?:Sync)?|open(?:Sync)?)\b[^}]*\}\s*from\s*['"]node:fs(?:\/promises)?['"]/.test(source);
  });
  // These persist separate snapshots, COS assignments or HITL exclusions; queue-stuck opens its train ledger read-only.
  expect(otherWriters.sort()).toEqual(['body-captains.ts', 'card-ownerless.ts', 'hitl-bundle.ts', 'queue-stuck.ts', 't-killer.ts']);
  const callers = [...files.scanSync({ cwd: src })].filter(file => {
    if (file === owner || /\.(?:test|spec)\./.test(file)) return false;
    return /\brecordMemory\b/.test(readFileSync(join(src, file), 'utf8'));
  });
  // TRIGGER-TICK-LOCK-SPIRAL: the stale-tick first aid records from inside the tick lock — the guardian pulse itself runs on that
  // tick, so a watcher inside the watched could never record its own stop (12-08 common-mode failure).
  expect(callers.sort()).toEqual([
    'graph-runner/capability-providers/computer-use-supervisor.ts', 'guardian-agent/pulse.ts',
    'kit/chaos-drill/doors.ts', 'kit/elan-stem/body-lineage-live.ts', 'kit/gh-governor/index.ts',
    'kit/immune/hitl-bundle.ts', 'kit/immune/retry-storm.ts',
    'loops/trigger-supervisor-immune.ts', 'loops/trigger-tick-immune.ts',
    'ux-sim/sim-world/elan-organ/elan-immune-hitl-bundle.ts',
    'ux-sim/sim-world/loop/trigger-memo-skip-hides-failure.ts',
    'ux-sim/sim-world/memory/core-finding-49736.ts',
    'ux-sim/sim-world/memory/immune-memory-llm-zero-reinject.ts',
    'ux-sim/sim-world/ops/m5-same-failure-lesson-apply.ts',
    'ux-sim/sim-world/supervisors/COREFIX-49593-1.ts',
    'ux-sim/sim-world/supervisors/COREFIX-49593-2.ts',
    'ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56078-PROOF.ts',
    'ux-sim/sim-world/supervisors/GOAL-M5-SAME-FAILURE-LESSON-APPLY-V2-PROOF.ts',
    'ux-sim/sim-world/supervisors/GOAL-RTCU-SUPERVISOR-METRICS-PROOF.ts',
    'ux-sim/sim-world/supervisors/IMMUNE-HSC-BODY-LINEAGE-LIVE.ts',
    'ux-sim/sim-world/supervisors/antibody-recurrence-cell.ts',
    'ux-sim/sim-world/supervisors/elan-memory-recall-first.ts',
    'ux-sim/sim-world/supervisors/immune-memory-llm-zero-reinject-v2.ts',
    'ux-sim/sim-world/supervisors/immune-memory-withdraw-door.ts',
    'ux-sim/sim-world/supervisors/immune-treg-overtreat-guard-live.ts',
    'worker/subagent-autopsy.ts',
  ]);
});
