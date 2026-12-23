// GUARDIAN-V4 ④ the pulse wiring: onlySub (the child) returns its one result · subLaunch (the body) leaves the due subs as
// children, never waits, harvests them next pulse, relaunches a failure and posts one incident when retries run out.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileMemory } from '../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from './body.js';
import { gp, guardianDef } from './def.js';
import { runResidentPulse, type PulseDeps } from './pulse.js';
import { recordWorldEvents, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { reuseLeaseProbes, shareLeaseProbes } from '../kit/resource-facts/availability-pulse.js';
import type { HostFact } from '../kit/resource-facts/types.js';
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

  test('a child does not repeat the preparation of the body, and the body still does all of it', () => {
    const run = (extra: Partial<PulseDeps>): string[] => {
      const did: string[] = [], note = (name: string) => () => { did.push(name); return null; };
      runResidentPulse(harness().deps(new Date(), {
        hostProposals: () => { did.push('proposals'); return 0; }, hostProposalsOverdue: note('overdue'), hostFacts: note('facts'), hostHealth: note('health'),
        standbyBaseline: note('standby'), maintWindow: note('maint'), publishAllocation: note('allocation'), ...extra,
      } as Partial<PulseDeps>));
      return did;
    };
    expect(run({ onlySub: 'fuel' })).toEqual([]);
    expect(run({ subLaunch: () => ({ dir: mkdtempSync(join(tmpdir(), 'guardian-subs-')), budgetMs: 5_000, retryMax: 1, argvFor: () => null }) })) // 출처: #42214 GUARDIAN-V4 detached child fixture below
      .toEqual(['proposals', 'overdue', 'facts', 'health', 'standby', 'maint', 'allocation']);
  });

  test('a child takes the young answers of its body and asks only the servers whose answer is old or missing', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'guardian-probes-')), 'guardian', 'pulse-probes.json');
    const maxAgeMin = gp('probe_reuse_max_min'), tick = 60_000;
    const facts = ['a', 'b', 'c'].map(host => ({ host }) as HostFact);
    const asked: string[][] = [];
    let load = 1;
    const probe = (hosts: readonly HostFact[]) => { asked.push(hosts.map(h => h.host)); return hosts.map(h => ({ host: h.host, reachable: h.host !== 'b', load1: load, ncpu: 4, rawOutput: Buffer.from('x') })); };
    const loads = (at: number, hosts = facts) => { asked.length = 0; return reuseLeaseProbes(hosts, file, maxAgeMin, probe, () => at).map(p => [p.host, p.reachable, p.load1]); };

    // nothing handed over: this child alone goes the old way
    expect(loads(0)).toEqual([['a', true, 1], ['b', false, 1], ['c', true, 1]]);
    expect(asked).toEqual([['a', 'b', 'c']]);

    shareLeaseProbes(facts, file, probe, () => 0);
    load = 9;
    expect(loads(maxAgeMin * tick)).toEqual([['a', true, 1], ['b', false, 1], ['c', true, 1]]);
    expect(asked).toEqual([]);
    expect(loads(maxAgeMin * tick + 1).map(r => r[2])).toEqual([9, 9, 9]);
    expect(loads(-1).map(r => r[2])).toEqual([9, 9, 9]); // a time from the future is no measurement

    // one server's answer is old, one server is new: only those two are asked
    const rows = JSON.parse(readFileSync(file, 'utf8')) as { askedAt: number; answer: { host: string } }[];
    writeFileSync(file, JSON.stringify(rows.map(r => ({ ...r, askedAt: r.answer.host === 'c' ? 0 : (maxAgeMin - 1) * tick }))));
    expect(loads((maxAgeMin + 1) * tick, [...facts, { host: 'new' } as HostFact])).toEqual([['a', true, 1], ['b', false, 1], ['c', true, 9], ['new', true, 9]]);
    expect(asked).toEqual([['c', 'new']]);

    // a broken answer and one from the future send only their own server back to be asked
    const whole = rows.map(r => ({ ...r, askedAt: 0 }));
    for (const broken of [{ askedAt: 0, answer: { host: 'a' } }, { ...whole[0], askedAt: undefined }, { ...whole[0], askedAt: 1 }, { ...whole[0], askedAt: '0' }, { askedAt: 0 }, null]) {
      writeFileSync(file, JSON.stringify([broken, ...whole.slice(1)]));
      expect(loads(0)).toEqual([['a', true, 9], ['b', false, 1], ['c', true, 1]]);
      expect(asked).toEqual([['a']]);
    }

    writeFileSync(file, '[{');
    expect(loads(0).map(r => r[2])).toEqual([9, 9, 9]);
  });

  test('the real child entry: no ssh on fresh answers, one server on one old answer, every server for a child that acts on them', () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-entry-')), bin = join(root, 'bin'), log = join(root, 'ssh.log');
    mkdirSync(bin);
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nfor a; do case "$a" in sim-*) echo "$a" >> '${log}';; esac; done\nprintf '4\\n1.0 1.0 1.0\\n8000000\\n9000000\\n'\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    recordWorldEvents(['sim-a', 'sim-b', 'sim-c'].map(host => ({ event: 'world-actor' as const, at: new Date().toISOString(), by: 'SIM',
      actor: { id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'live' as const,
        meta: { registryState: 'active', registryHealth: 'ready', tags: ['billing:owned'] } } })), resourceLedgerPath(root));
    const script = `
      const { livePulseDeps } = await import(${JSON.stringify(join(import.meta.dir, 'pulse.ts'))});
      const { readFileSync, writeFileSync, existsSync } = await import('node:fs');
      const log = ${JSON.stringify(log)}, file = ${JSON.stringify(join(root, 'loop-agents/guardian/pulse-probes.json'))};
      const run = sub => { writeFileSync(log, ''); const d = livePulseDeps(new Date(), sub); try { d.probes(); } finally { d.close(); } return [...new Set(readFileSync(log, 'utf8').split('\\n').filter(Boolean))].sort(); };
      const out = { alone: run('fuel'), body: run(), child: run('fuel') };
      const rows = JSON.parse(readFileSync(file, 'utf8'));
      writeFileSync(file, JSON.stringify(rows.map(r => r.answer.host === 'sim-b' ? { ...r, askedAt: 0 } : r)));
      out.oneOld = run('fuel'); out.acts = run('vm');
      console.log('OUT' + JSON.stringify(out));`;
    const r = Bun.spawnSync([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe',
      env: { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_CONFIG_DIR: root, PATH: `${bin}:${process.env.PATH}` } });
    const line = r.stdout.toString().split('\n').find(l => l.startsWith('OUT'));
    if (!line) throw Error(r.stderr.toString());
    const all = ['sim-a', 'sim-b', 'sim-c'];
    expect(JSON.parse(line.slice(3))).toEqual({ alone: all, body: all, child: [], oneOld: ['sim-b'], acts: all });
  });

  test('a sub that can stop, delete, drain or buy measures the servers itself', () => {
    const src = readFileSync(join(import.meta.dir, 'pulse.ts'), 'utf8');
    const readsOnly = JSON.parse(/READS_ONLY[^=]*= (\[[^\]]*\])/u.exec(src)![1]!.replaceAll("'", '"')) as SubAgentId[];
    const risky = new Set(['route-away', 'review-cap-raise', 'lease-close', 'swarm-reclaim', 'flap-hold', 'catalog-mark', 'vm-burst', 'input-cut', 'host-converge', 'reap', 'hand-wt-age', 'host-load-relief', 'scale-proposal']);
    const subs = guardianDef().subs;
    expect(readsOnly).not.toEqual([]);
    for (const id of readsOnly) expect(subs.find(s => s.id === id)!.rights.filter(a => risky.has(a))).toEqual([]);
    for (const id of ['vm', 'macrophage', 'lease'] as const) expect(subs.find(s => s.id === id)!.rights.some(a => risky.has(a))).toBe(true);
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
