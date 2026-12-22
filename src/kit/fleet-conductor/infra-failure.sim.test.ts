// FLEET-INFRA-FAILURE-NO-ATTEMPT — scene: a capsule that died of its host (disk full · git spawn · ssh) never spends a goal attempt,
// the host leaves placement for infra_failure.host_cooldown_min, the goal is placed again elsewhere · the one-shot revive returns
// carded infra goals to routed. Shipped policy (graphs/policies/fleet-conductor.yaml) · real node bodies · fake ports · literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heldHosts, loadFleetConductorPolicy, nodeAutopsy, nodePlace, readLedger, reviveInfraCarded, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from './graph-nodes.js';
import { conductorTestDir } from './conductor-test-dir.js';
import { infraFailureOf } from './index.js';

const policy = loadFleetConductorPolicy();
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const T0 = new Date('2026-12-05T00:00:00Z');
function goal(id: string, over: Partial<GoalRow>): GoalRow {
  return { id, version: '0.4.6', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: '', route: 'goal', why: '', status: 'verified',
    // 출처: #42815 — a fresh ledger row (nodeRoute writes attempts 0)
    attempts: 0, at: '2026-12-04T00:00:00Z', triedHosts: [], goal: `goal ${id}`, ...over };
}
function deps(ledger: Partial<Ledger>, now: Date, launched: string[] = [], launch: (host: string) => { ok: boolean; detail: string } = () => ({ ok: true, detail: 'ok' })): ConductorDeps {
  const dir = conductorTestDir('fc-infra-'); dirs.push(dir);
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {}, ...ledger }));
  const ports = {
    hosts: () => ['minih', 'aws2'],
    // CONDUCTOR-ROOM-FROM-SLOTS: 8 cores · load 7 → 1 batch slot per host (worker-fleet.yaml batch.cpu_per_capsule)
    batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
    accountPin: () => ({ account: null, why: 'test' }),
    launch: (host: string) => { launched.push(host); return launch(host); },
  } as unknown as ConductorPorts;
  return { now, dir, runId: 'sim', policy, ports };
}

describe('fleet infra failure — no attempt spent', () => {
  test('observed review and git host faults re-place without spending an attempt', () => {
    for (const summary of [
      'review fallback: GLM review is prohibited (openrouter/z-ai/glm-5.3)',
      'git worktree add failed — error: cannot update ref',
      'git worktree base sync failed — origin/main unavailable',
      'salvage push failed: Command failed: git status --porcelain',
    ]) {
      const launched: string[] = [];
      const d = deps({ goals: { A: goal('A', { status: 'autopsy', attempts: 2, host: 'minih', summary }) } }, T0, launched);
      nodeAutopsy(d);
      expect(readLedger(d).goals.A).toMatchObject({ status: 'verified', attempts: 2 });
      expect(nodePlace(d).outcome).toBe('placed');
      expect(launched).toEqual(['aws2']);
    }
  });
  test('policy: the shipped patterns read the real ledger tails · a goal failure is not infra', () => {
    expect(policy.infraFailure.hostCooldownMin).toBe(20);   // FLEET-HOST-HOLD-SHORT (12-12)
    expect(policy.infraFailure.requeueMax).toBe(6);
    expect(infraFailureOf("error: unable to write file src/x.ts: No space left on device", policy)).toBe('no space left on device');
    expect(infraFailureOf('write EPIPE ENOSPC', policy)).toBe('\\bENOSPC\\b');
    expect(infraFailureOf('child-harness spawn: Command failed: git worktree add /x', policy)).toBe('child-harness spawn: Command failed: git ');
    expect(infraFailureOf('ssh: connect to host minih port 22: Connection refused', policy)).not.toBeNull();
    expect(infraFailureOf('tests failed: 3 expect() calls', policy)).toBeNull();
    expect(infraFailureOf('salvage push failed after goal timeout', policy)).toBeNull();
  });

  test('autopsy: ENOSPC on minih → attempts stay 1 · verified again · minih held host_cooldown_min · a goal failure still spends one', () => {
    const d = deps({ goals: {
      A: goal('A', { status: 'autopsy', attempts: 1, host: 'minih', summary: 'fatal: No space left on device' }),
      B: goal('B', { status: 'autopsy', attempts: 1, host: 'aws2', summary: 'tests failed: 3 expect() calls' }),
    } }, T0);
    const out = nodeAutopsy(d);
    const l = readLedger(d);
    expect(out.decided).toMatchObject({ A: 'infra→verified' });
    expect(l.goals.A!.attempts).toBe(1);
    expect(l.goals.A!.infraRequeues).toBe(1);
    expect(l.goals.A!.triedHosts).toEqual(['minih']);
    expect(l.hostHolds).toEqual({ 'minih': { until: '2026-12-05T00:20:00.000Z', why: 'infra: no space left on device', at: '2026-12-05T00:00:00.000Z' } });
    expect(l.hostHoldCounts).toEqual({ 'infra: no space left on device': 1 });
    expect(l.goals.B!.cls).not.toBe('infra');
  });

  test('place: a held host gets no batch · the hold expires by itself', () => {
    const hold = { 'minih': { until: '2026-12-05T01:00:00.000Z', why: 'infra', at: '2026-12-05T00:00:00.000Z' } };
    const launched: string[] = [];
    const d = deps({ goals: { A: goal('A', {}) }, hostHolds: hold }, new Date('2026-12-05T00:30:00Z'), launched);
    expect(nodePlace(d).outcome).toBe('placed');
    expect(launched).toEqual(['aws2']);
    const later = deps({ goals: {}, hostHolds: hold }, new Date('2026-12-05T01:00:01Z'));
    expect([...heldHosts(later, readLedger(later))]).toEqual([]);
  });

  test('place: a launch that fails with ENOSPC holds that host · the batch goes to the next', () => {
    const launched: string[] = [];
    const d = deps({ goals: { A: goal('A', {}) } }, T0, launched, (h) => h === 'minih' ? { ok: false, detail: 'mkdir: No space left on device' } : { ok: true, detail: 'ok' });
    expect(nodePlace(d).outcome).toBe('placed');
    expect(launched).toEqual(['minih', 'aws2']);
    expect(Object.keys(readLedger(d).hostHolds ?? {})).toEqual(['minih']);
  });

  test('re-placement sizes each host batch by its own slots', () => {
    const d = deps({ goals: { A: goal('A', {}), B: goal('B', {}), C: goal('C', {}) } }, T0);
    const sizes: Array<[string, number]> = [];
    const ports = { ...d.ports, launch: (host: string, _id: string, goals: readonly unknown[]) => { sizes.push([host, goals.length]); return { ok: true, detail: 'ok' }; } } as ConductorPorts;
    expect(nodePlace({ ...d, ports }).outcome).toBe('placed');
    expect(sizes).toEqual([['minih', 1], ['aws2', 1]]);
  });

  test('past requeue_max infra re-places → one card (infra-persistent)', () => {
    const d = deps({ goals: { A: goal('A', { status: 'autopsy', attempts: 0, host: 'minih', infraRequeues: 6, summary: 'ENOSPC' }) } }, T0);
    expect(nodeAutopsy(d).decided).toEqual({ A: 'infra→card' });
    expect(readLedger(d).goals.A!.cls).toBe('infra-persistent');
  });

  test('revive: carded infra goals → routed with attempts 0 · goal failures stay carded · before→after counts', () => {
    const d = deps({ goals: {
      A: goal('A', { status: 'carded', attempts: 3, host: 'minih', cls: 'unclassified', summary: '... No space left on device', failureHistoryComplete: true, failureHistory: ['... No space left on device'] }),
      B: goal('B', { status: 'carded', attempts: 3, host: 'minih', summary: 'child-harness spawn: Command failed: git worktree add', failureHistoryComplete: true, failureHistory: ['child-harness spawn: Command failed: git worktree add'] }),
      C: goal('C', { status: 'carded', attempts: 3, host: 'aws2', summary: 'tests failed' }),
      D: goal('D', { status: 'carded', attempts: 0, route: 'human', summary: 'ENOSPC' }),
      E: goal('E', { status: 'carded', attempts: 3, summary: 'ENOSPC', failureHistoryComplete: true, failureHistory: ['tests failed', 'ENOSPC'] }),
      F: goal('F', { status: 'carded', attempts: 3, summary: 'ENOSPC' }),
    } }, T0);
    const out = reviveInfraCarded(d);
    expect(out).toEqual({ outcome: 'revived', before: { carded: 6, routed: 0 }, after: { carded: 4, routed: 2 }, revived: ['A', 'B'] });
    const l = readLedger(d);
    expect(l.goals.A!.attempts).toBe(0);
    expect(l.goals.A!.goal).toBeUndefined();
    expect(l.goals.A!.revived).toEqual({ at: '2026-12-05T00:00:00.000Z', attempts: 3, cls: 'unclassified', host: 'minih' });
    expect(l.goals.C!.status).toBe('carded');
    expect(reviveInfraCarded(d)).toEqual({ outcome: 'none', before: { carded: 4, routed: 2 }, after: { carded: 4, routed: 2 }, revived: [] });
  });

  test('revive: legacy HQ cards require a parseable, all-infra summary', () => {
    const hqUnknown = '본부는 unknown gen unknown — 원장 쓰기는 지금 본부로 보내라';
    const card = { status: 'carded', cls: 'hq-unknown', why: 'hq-unknown · retries spent' } as const;
    const d = deps({ goals: {
      'HQ-ONLY': goal('HQ-ONLY', { ...card, failureHistory: null, summary: `HQ-ONLY-1: ${hqUnknown} · HQ-ONLY-2: ${hqUnknown}` }),
      'HQ-MIXED': goal('HQ-MIXED', { ...card, summary: `HQ-MIXED-1: gate failed · HQ-MIXED-2: ${hqUnknown}` }),
      'HQ-BARE': goal('HQ-BARE', { ...card, summary: hqUnknown }),
      'HQ-MALFORMED': goal('HQ-MALFORMED', { ...card, summary: `gate failed · HQ-MALFORMED-2: ${hqUnknown}` }),
      'HQ-INCOMPLETE': goal('HQ-INCOMPLETE', { ...card, failureHistory: [hqUnknown], failureHistoryComplete: false, summary: `HQ-INCOMPLETE-1: ${hqUnknown}` }),
      'HQ-EMPTY': goal('HQ-EMPTY', { ...card, failureHistory: [], failureHistoryComplete: true, summary: `HQ-EMPTY-1: ${hqUnknown}` }),
    } }, T0);

    expect(reviveInfraCarded(d)).toMatchObject({ outcome: 'revived', revived: ['HQ-ONLY'] });
    const ledger = readLedger(d);
    expect(ledger.goals['HQ-ONLY']?.status).toBe('routed');
    for (const id of ['HQ-MIXED', 'HQ-BARE', 'HQ-MALFORMED', 'HQ-INCOMPLETE', 'HQ-EMPTY']) {
      expect(ledger.goals[id]?.status).toBe('carded');
    }
  });
});

// LAUNCH-REFUSED-REWRITE (12-12 02:3x KST): LAND-REPAIR-45409 was written 16:34Z without ## CONTRACT; the autopsy retried the SAME
// stored text (status verified) 3× → the launch lint refused it 3× → carded. A refused text is rewritten (routed, goal dropped).
describe('fleet autopsy — a launch-refused goal is rewritten, not re-launched', () => {
  const refused = 'mission startup failed before receipt: PrinciplesRefusedError: principles-lint core-edge-proof @launch · mission run: Add one ## CONTRACT section with fenced YAML';
  test('launch-contract-refused → routed · stored goal and brain dropped · attempt spent', () => {
    const d = deps({ goals: { R: goal('LAND-REPAIR-45409', { id: 'LAND-REPAIR-45409', status: 'autopsy', attempts: 1, host: 'msb1', summary: refused, brain: 'llm' }) } }, T0);
    // the ledger key is the goal id
    const l0 = readLedger(d); l0.goals['LAND-REPAIR-45409'] = l0.goals.R!; delete l0.goals.R;
    writeFileSync(join(d.dir, 'ledger.json'), JSON.stringify(l0));
    expect(nodeAutopsy(d).decided).toEqual({ 'LAND-REPAIR-45409': 'launch-contract-refused→routed' });
    const g = readLedger(d).goals['LAND-REPAIR-45409']!;
    expect(g).toMatchObject({ status: 'routed', attempts: 2, cls: 'launch-contract-refused' });
    expect(g.goal).toBeUndefined();
    expect(g.brain).toBeUndefined();
  });
  test('edge: a retry class whose text was not refused keeps its text and goes straight back to verified', () => {
    const d = deps({ goals: { A: goal('A', { status: 'autopsy', attempts: 1, host: 'aws2', summary: 'Error: agent exited with code 1: max turns' }) } }, T0);
    expect(nodeAutopsy(d).decided).toEqual({ A: 'relay-max-turns→verified' });
    expect(readLedger(d).goals.A).toMatchObject({ status: 'verified', attempts: 2, goal: 'goal A' });
  });
  test('edge: retries spent → still a card (the rewrite never bypasses retry_max)', () => {
    const d = deps({ goals: { A: goal('A', { status: 'autopsy', attempts: policy.placement.retryMax, host: 'aws2', summary: refused }) } }, T0);
    nodeAutopsy(d);
    expect(readLedger(d).goals.A!.status).not.toBe('routed');
  });
});
