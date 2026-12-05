// FLEET-INFRA-FAILURE-NO-ATTEMPT — scene: a capsule that died of its host (disk full · git spawn · ssh) never spends a goal attempt,
// the host leaves placement for infra_failure.host_cooldown_min, the goal is placed again elsewhere · the one-shot revive returns
// carded infra goals to routed. Shipped policy (graphs/policies/fleet-conductor.yaml) · real node bodies · fake ports · literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { heldHosts, loadFleetConductorPolicy, nodeAutopsy, nodePlace, readLedger, reviveInfraCarded, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from './graph-nodes.js';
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
  const dir = mkdtempSync(join(tmpdir(), 'fc-infra-')); dirs.push(dir);
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {}, ...ledger }));
  const ports = {
    hosts: () => ['minih', 'aws2'],
    accountPin: () => ({ account: null, why: 'test' }),
    launch: (host: string) => { launched.push(host); return launch(host); },
  } as unknown as ConductorPorts;
  return { now, dir, runId: 'sim', policy, ports };
}

describe('fleet infra failure — no attempt spent', () => {
  test('policy: the shipped patterns read the real ledger tails · a goal failure is not infra', () => {
    expect(policy.infraFailure.hostCooldownMin).toBe(60);
    expect(policy.infraFailure.requeueMax).toBe(6);
    expect(infraFailureOf("error: unable to write file src/x.ts: No space left on device", policy)).toBe('no space left on device');
    expect(infraFailureOf('write EPIPE ENOSPC', policy)).toBe('\\bENOSPC\\b');
    expect(infraFailureOf('child-harness spawn: Command failed: git worktree add /x', policy)).toBe('child-harness spawn: Command failed: git ');
    expect(infraFailureOf('ssh: connect to host minih port 22: Connection refused', policy)).not.toBeNull();
    expect(infraFailureOf('tests failed: 3 expect() calls', policy)).toBeNull();
    expect(infraFailureOf('salvage push failed after goal timeout', policy)).toBeNull();
  });

  test('autopsy: ENOSPC on minih → attempts stay 1 · verified again · minih held 60 min · a goal failure still spends one', () => {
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
    expect(l.hostHolds).toEqual({ minih: { until: '2026-12-05T01:00:00.000Z', why: 'infra: no space left on device', at: '2026-12-05T00:00:00.000Z' } });
    expect(l.goals.B!.cls).not.toBe('infra');
  });

  test('place: a held host gets no batch · the hold expires by itself', () => {
    const hold = { minih: { until: '2026-12-05T01:00:00.000Z', why: 'infra', at: '2026-12-05T00:00:00.000Z' } };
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

  test('past requeue_max infra re-places → one card (infra-persistent)', () => {
    const d = deps({ goals: { A: goal('A', { status: 'autopsy', attempts: 0, host: 'minih', infraRequeues: 6, summary: 'ENOSPC' }) } }, T0);
    expect(nodeAutopsy(d).decided).toEqual({ A: 'infra→card' });
    expect(readLedger(d).goals.A!.cls).toBe('infra-persistent');
  });

  test('revive: carded infra goals → routed with attempts 0 · goal failures stay carded · before→after counts', () => {
    const d = deps({ goals: {
      A: goal('A', { status: 'carded', attempts: 3, host: 'minih', cls: 'unclassified', summary: '... No space left on device' }),
      B: goal('B', { status: 'carded', attempts: 3, host: 'minih', summary: 'child-harness spawn: Command failed: git worktree add' }),
      C: goal('C', { status: 'carded', attempts: 3, host: 'aws2', summary: 'tests failed' }),
      D: goal('D', { status: 'carded', attempts: 0, route: 'human', summary: 'ENOSPC' }),
    } }, T0);
    const out = reviveInfraCarded(d);
    expect(out).toEqual({ outcome: 'revived', before: { carded: 4, routed: 0 }, after: { carded: 2, routed: 2 }, revived: ['A', 'B'] });
    const l = readLedger(d);
    expect(l.goals.A!.attempts).toBe(0);
    expect(l.goals.A!.goal).toBeUndefined();
    expect(l.goals.A!.revived).toEqual({ at: '2026-12-05T00:00:00.000Z', attempts: 3, cls: 'unclassified', host: 'minih' });
    expect(l.goals.C!.status).toBe('carded');
    expect(reviveInfraCarded(d)).toEqual({ outcome: 'none', before: { carded: 2, routed: 2 }, after: { carded: 2, routed: 2 }, revived: [] });
  });
});
