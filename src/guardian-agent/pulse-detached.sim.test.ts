// GUARDIAN-V4 ④ the pulse wiring: onlySub (the child) returns its one result · subLaunch (the body) leaves the due subs as
// children, never waits, harvests them next pulse, relaunches a failure and posts one incident when retries run out.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileMemory } from '../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from './body.js';
import { runResidentPulse, type PulseDeps } from './pulse.js';
import type { SubAgentId } from './subagents.js';

function harness() {
  const root = mkdtempSync(join(tmpdir(), 'guardian-detached-'));
  const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const posts: Array<{ key: string; to: string; body: string }> = [];
  const probes = [{ host: 'minim5', reachable: true, load1: 1.9, ncpu: 18 }];
  const view = (now: Date): GuardianView => ({ now, probes, procs: new Map(), registry: new Map(), ready: { total: 0, p0: 0 }, hands: [] });
  const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: (key, to, body) => { posts.push({ key, to, body }); return posts.length; }, audit: () => {} };
  const deps = (now: Date, extra: Partial<PulseDeps> = {}): PulseDeps => ({
    stateRoot: root, now, memory,
    probes: () => probes, fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {},
    supervisors: () => [],
    post: (key, to, body) => { posts.push({ key, to, body }); return posts.length; },
    heavy: () => ({ view: view(now), ports, close: () => {} }),
    beat: () => {},
    ...extra,
  });
  return { root, posts, deps };
}

const OK = `{"kpi":{"value":"ok","ok":true},"actions":[]}`;
const childArgv = (failing: SubAgentId) => (agent: SubAgentId): readonly string[] =>
  agent === failing ? ['/bin/sh', '-c', 'exit 3'] : ['/bin/sh', '-c', `sleep 0.4; echo '${OK}'`];
const settle = (ms: number) => Bun.sleep(ms);

describe('GUARDIAN-V4 ④ pulse wiring — child mode and detached body mode', () => {
  test('onlySub: the child runs that one sub and hands back its result; no route, no picks', () => {
    const h = harness();
    const r = runResidentPulse(h.deps(new Date(), { onlySub: 'fuel' }));
    expect(r.spawned).toEqual(['fuel']);
    expect(r.subResult?.kpi.value).toBeString();
    expect(r.route).toBeNull();
  });

  test('onlySub of an id that agent.yaml does not declare → a failed result, not a throw', () => {
    const h = harness();
    const r = runResidentPulse(h.deps(new Date(), { onlySub: 'nope' as SubAgentId }));
    expect(r.subResult?.kpi.ok).toBe(false);
  });

  test('detached dispatch stops at the pulse deadline and leaves unavailable jobs due', () => {
    const h = harness();
    const asked: string[] = [];
    let clock = 0;
    const r = runResidentPulse(h.deps(new Date(), {
      clock: () => clock,
      subLaunch: () => ({
        dir: join(h.root, 'subs'), budgetMs: 5_000, retryMax: 1, // 출처: #42214 GUARDIAN-V4 detached child fixture below
        argvFor: id => {
          asked.push(id);
          clock = 240_000; // guardian agent.yaml pulse_budget_sec
          return null;
        },
      }),
    }));
    expect(asked).toEqual(['pulse']);
    expect(r.deferred?.slice(0, 3)).toEqual(['pulse', 'lease', 'fuel']);
    expect(r.jobs?.filter(job => job.status === 'running')).toEqual([]);
    expect(h.deps(new Date()).memory.readState().sent['spawn:pulse']).toBeUndefined();
  });

  test('detached: the pulse launches the due subs without waiting · next pulse harvests them · the failing one is retried then one incident to the L0 · the others stay healthy', async () => {
    const h = harness();
    const dir = join(h.root, 'subs');
    // 출처: #42214 GUARDIAN-V4 sim bound — budget far above a 0.4 s child · one retry = agent.yaml sub_retry_max
    const launch = () => ({ dir, argvFor: childArgv('pulse'), budgetMs: 5_000, retryMax: 1 });
    const t0 = Date.now();
    const r1 = runResidentPulse(h.deps(new Date(), { subLaunch: launch }));
    const tickMs = Date.now() - t0;
    expect(r1.spawned).toEqual([]); // nothing harvested yet — the children are still running
    // 출처: #42214 GUARDIAN-V4 sim bound — 10 × 0.4 s serial would be ≥ 4 s
    expect(tickMs).toBeLessThan(400 * 10);

    await settle(900);
    const r2 = runResidentPulse(h.deps(new Date(), { subLaunch: launch }));
    const done = r2.spawned.map(s => s.split('(')[0]);
    // 출처: #42214 GUARDIAN-V4 sim bound — at least half of the 10 healthy children finish inside the 0.9 s settle
    expect(done.length).toBeGreaterThanOrEqual(5);
    expect(done).not.toContain('pulse'); // failed once → relaunched (attempt 2), not reported yet
    expect(r2.subIncidents ?? []).toEqual([]);

    await settle(300);
    const r3 = runResidentPulse(h.deps(new Date(), { subLaunch: launch }));
    expect(r3.subIncidents).toEqual(['pulse']);
    const inc = h.posts.filter(p => p.key.startsWith('guardian-sub-incident:pulse:'));
    expect(inc.length).toBe(1);
    expect(inc[0]!.body).toContain('GUARDIAN-V4');
  });
});
