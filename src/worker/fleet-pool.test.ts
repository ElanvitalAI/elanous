// UNIFIED-FLEET-POOL — pure pieces: the policy file · body room from RAM/CPU · placement by shape · universe · going away · the
// account gate. Literal expectations (규칙 11) — no count anywhere but the host's own facts.
import { describe, expect, test } from 'bun:test';
import { bodyRoom, loadFleetPoolPolicy, parseFleetPoolPolicy, placeTask, shapeOf, type BodyFact, type PoolEnvelope } from './fleet-pool.js';

const policy = loadFleetPoolPolicy();
const env = (extra: Partial<PoolEnvelope> = {}): PoolEnvelope => ({ taskId: 't1', description: 'd', prompt: 'p', payer: 'claude', universe: 'prod', ...extra });
const host = (id: string, kind: BodyFact['kind'], free: number, extra: Partial<BodyFact> = {}): BodyFact =>
  ({ id: `${id}/${kind}`, kind, host: id, universe: 'prod', online: true, ramTotalMb: 64000, ramFreeMb: free, ...extra });
const none = new Map();

describe('fleet-pool policy', () => {
  test('the file has no count cap — only per-kind RAM/CPU, shapes, account concurrency, context, leases', () => {
    expect(policy.bodies).toEqual({ 'in-process': { rssMb: 160, cpu: 0.25 }, 'child-harness': { rssMb: 900, cpu: 1 }, pod: { rssMb: 2048, cpu: 1 }, 'hand-tab': { rssMb: 350, cpu: 0.5 } });
    expect(policy.shapes).toEqual({ light: ['in-process', 'child-harness', 'pod'], artifact: ['child-harness', 'pod', 'in-process'], heavy: ['pod', 'child-harness', 'in-process'], stateful: ['hand-tab', 'pod'], interactive: ['hand-tab'] });
    expect([policy.parentBudgetTokens, policy.leaseTtlS, policy.preemptGraceS, policy.maxRedispatch, policy.goingAwayDir]).toEqual([24000, 90, 30, 6, 'RES/graph-state/going-away']);
    expect(policy.accountConcurrency['openai-codex']).toBe(24);
  });

  test('a bad file names every bad key', () => {
    expect(() => parseFleetPoolPolicy({ bodies: {}, shapes: { light: ['tank'] } })).toThrow(/bodies\.in-process: a mapping is required.*shapes\.light: a list of in-process \| child-harness \| pod \| hand-tab is required/);
  });
});

describe('body room', () => {
  test('RAM: min(total − 4096, free) ÷ rss — 1760 MiB free → 11 in-process · 9000 → 10 child harnesses', () => {
    expect(bodyRoom({ ...host('local', 'in-process', 1760), ramTotalMb: 8000 }, { ramMb: 0, cpu: 0, byBody: {} }, policy)).toBe(11);
    expect(bodyRoom(host('wk-a', 'child-harness', 9000), { ramMb: 0, cpu: 0, byBody: {} }, policy)).toBe(10);
  });
  test('CPU binds when tighter: 4 cores · load 3 → 1 core ÷ 0.25 = 4 in-process', () => {
    expect(bodyRoom(host('m', 'in-process', 60000, { cpus: 4, load1: 3 }), { ramMb: 0, cpu: 0, byBody: {} }, policy)).toBe(4);
  });
  test('what already runs on the host is subtracted — 64 GiB free, 900 MiB held → one fewer', () => {
    expect(bodyRoom(host('a', 'child-harness', 9000), { ramMb: 900, cpu: 1, byBody: {} }, policy)).toBe(9);
  });
  test('a ledger-counted body (Pod pool) answers its free count', () => {
    expect(bodyRoom({ id: 'pods/pod', kind: 'pod', host: 'pods', universe: 'prod', online: true, freeSlots: 3 }, { ramMb: 0, cpu: 0, byBody: {} }, policy)).toBe(3);
  });
});

describe('placement', () => {
  test('shape from the envelope', () => {
    expect([shapeOf(env(), policy), shapeOf(env({ argv: ['x'] }), policy), shapeOf(env({ budgetMinutes: 30 }), policy), shapeOf(env({ interactive: true }), policy)]).toEqual(['light', 'artifact', 'heavy', 'interactive']);
  });
  test('most RAM room first among bodies of the first fitting kind', () => {
    const p = placeTask({ env: env({ artifact: true }), bodies: [host('a', 'child-harness', 4500), host('b', 'child-harness', 9000)], loads: none, avoid: new Set(), payerLive: 0, gate: null, policy });
    expect(p).toEqual({ kind: 'run', body: host('b', 'child-harness', 9000) });
  });
  test('a going-away body and a body of another universe get no work', () => {
    const p = placeTask({ env: env({ universe: 'test' }), bodies: [host('a', 'in-process', 9000, { goingAway: true, universe: 'test' }), host('b', 'in-process', 9000)], loads: none, avoid: new Set(), payerLive: 0, gate: null, policy });
    expect(p).toEqual({ kind: 'wait', reason: 'no in-process/child-harness/pod body serves universe test' });
  });
  test('the account gate: concurrency × pace factor — 16 × 0.5 = 8 · factor 0 = none', () => {
    const b = [host('a', 'in-process', 60000)];
    expect(placeTask({ env: env(), bodies: b, loads: none, avoid: new Set(), payerLive: 8, gate: { concurrency: 16, factor: 0.5 }, policy })).toEqual({ kind: 'wait', reason: 'account claude paced (8/8 live · factor 0.5)' });
    expect(placeTask({ env: env(), bodies: b, loads: none, avoid: new Set(), payerLive: 7, gate: { concurrency: 16, factor: 0.5 }, policy }).kind).toBe('run');
    expect(placeTask({ env: env(), bodies: b, loads: none, avoid: new Set(), payerLive: 0, gate: { concurrency: null, factor: 0 }, policy })).toEqual({ kind: 'wait', reason: 'account claude paced (0/0 live · factor 0)' });
  });
});
