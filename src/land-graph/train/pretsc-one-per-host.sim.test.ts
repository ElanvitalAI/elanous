// TRAIN-TSC-ONE-HEAVY-SLOT — 12-22 20:43 KST: seven cars asked for a pre-tsc at once and ran on two hosts (minim5 ×4 · aws8 ×3); all seven
// were cut at 600 s. A check alone takes about a minute. The world below keeps that shape: a host shared by two checks answers no one.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseLandTrainPolicy } from './plan.js';
import { PretscHosts, type PretscHostFitPolicy } from './pretsc-fit.js';
import { livePaths, livePorts, TSC_OCCUPIED_PROBE } from './live.js';
import { resetResourceFactsCache } from '../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../resource-ledger/resource-ledger.js';
import type { ShardResult } from './body.js';

const shipped = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8')).freshness.pretscHostFit!;
const fit: PretscHostFitPolicy = { ...shipped, waitPollSec: 0.02 };
const HOSTS = ['minim5', 'aws8', 'aws10', 'msb1'];
const ALONE_MS = 30;
const green = (host: string): ShardResult => ({ verdict: 'green', detail: `pre-tsc@${host} rc=0`, signature: '' });
const cut = (host: string): ShardResult => ({ verdict: 'unmeasured', detail: `pre-tsc@${host} rc=124`, signature: 'tsc:124' });

/** Hosts where two checks at once starve each other. */
function world() {
  const now = new Map<string, number>(); let peak = 0; const ran: string[] = [];
  return { ran, peak: () => peak, check: async (host: string): Promise<ShardResult> => {
    now.set(host, (now.get(host) ?? 0) + 1); peak = Math.max(peak, now.get(host)!); ran.push(host);
    await Bun.sleep(ALONE_MS);
    const shared = now.get(host)! > 1; now.set(host, now.get(host)! - 1);
    return shared ? cut(host) : green(host);
  } };
}
const notes: { host: string | null }[] = [];
const run = (h: PretscHosts, w: ReturnType<typeof world>, hosts = HOSTS, wallMs = 2_000, signal?: AbortSignal) =>
  h.run(hosts, fit, { deadlineMs: Date.now() + wallMs, ...(signal ? { signal } : {}) }, w.check, row => { notes.push(row); });

describe('TRAIN-TSC-ONE-HEAVY-SLOT', () => {
  test('the shipped policy allows one full type check per host', () => { expect(shipped.perHost).toBe(1); });

  test('seven cars at once, four hosts: no host is shared and every car gets its answer', async () => {
    const w = world(), h = new PretscHosts();
    const got = await Promise.all(Array.from({ length: 7 }, () => run(h, w)));
    expect(got.map(r => r.verdict)).toEqual(Array(7).fill('green'));
    expect(w.peak()).toBe(1);
    expect(new Set(w.ran.slice(0, 4))).toEqual(new Set(HOSTS));
    expect(HOSTS.map(x => h.running(x))).toEqual([0, 0, 0, 0]);
  });

  test('a host that runs someone else’s type check is passed over; when all do, the car waits for one to end', async () => {
    const busy = new Set(['minim5']);
    const w = world(), h = new PretscHosts(async x => busy.has(x));
    expect((await run(h, w)).verdict).toBe('green');
    expect(w.ran).toEqual(['aws8']);
    for (const x of HOSTS) busy.add(x);
    setTimeout(() => busy.delete('msb1'), 60);
    expect((await run(h, w)).detail).toContain('pre-tsc@msb1');
  });

  test('cars that wait look at an occupied host once per poll together, and go in when it ends', async () => {
    let looks = 0, busy = true;
    const h = new PretscHosts(async () => { looks++; await Bun.sleep(1); return busy; }), w = world(), poll = 0.1, polls = 5, oncePerPoll = polls + 1;
    const cars = Promise.all(Array.from({ length: 6 }, () => h.run(['minim5'], { ...fit, waitPollSec: poll }, { deadlineMs: Date.now() + 10_000 }, w.check, () => {})));
    await Bun.sleep(poll * 1000 * polls);
    const before = looks; busy = false;
    expect(before).toBeGreaterThan(1);
    expect(before).toBeLessThanOrEqual(oncePerPoll); // it was one look per millisecond
    expect((await cars).map(r => r.verdict)).toEqual(Array(6).fill('green'));
    expect(w.peak()).toBe(1);
  });

  test('a car that comes just before the shared answer ends sees the freed host within that poll', async () => {
    let busy = true; const poll = 0.4, pollMs = poll * 1000;
    const h = new PretscHosts(async () => busy), w = world(), slow = { ...fit, waitPollSec: poll };
    const first = new AbortController();
    const gone = h.run(['minim5'], slow, { deadlineMs: Date.now() + 10_000, signal: first.signal }, w.check, () => {});
    await Bun.sleep(pollMs * 0.6); first.abort(); await gone; // it found the host occupied and left: nobody else is waiting
    busy = false; const from = Date.now();
    expect((await h.run(['minim5'], slow, { deadlineMs: Date.now() + 10_000 }, w.check, () => {})).verdict).toBe('green');
    expect(Date.now() - from).toBeLessThan(pollMs);
  });

  test('the wait is inside the wall: nothing free until the wall means «not measured», never a red and never a longer wall', async () => {
    const w = world(), h = new PretscHosts(async () => true), from = Date.now();
    const r = await run(h, w, HOSTS, 120);
    expect([r.verdict, r.signature]).toEqual(['unmeasured', 'tsc:124']);
    expect((await run(h, world(), HOSTS, 60_000, AbortSignal.abort())).verdict).toBe('unmeasured'); // cancelled before it came in
    expect(Date.now() - from).toBeLessThan(1_000);
    expect([w.ran, HOSTS.map(x => h.running(x))]).toEqual([[], [0, 0, 0, 0]]);
    expect(notes.at(-1)!.host).toBeNull();
  });

  test('an aborted train stops waiting and holds no host', async () => {
    const ac = new AbortController(), h = new PretscHosts(async () => true);
    setTimeout(() => ac.abort(), 30);
    expect((await run(h, world(), HOSTS, 60_000, ac.signal)).verdict).toBe('unmeasured');
    expect(HOSTS.map(x => h.running(x))).toEqual([0, 0, 0, 0]);
  });

  test('a host that never answers the look costs no more than the wall, and an abort ends the look at once', async () => {
    const h = new PretscHosts(() => new Promise(() => {})), from = Date.now();
    expect((await run(h, world(), HOSTS, 100)).verdict).toBe('unmeasured');
    const ac = new AbortController(); setTimeout(() => ac.abort(), 30);
    expect((await run(h, world(), HOSTS, 60_000, ac.signal)).verdict).toBe('unmeasured');
    expect((await run(h, world(), HOSTS, 60_000, AbortSignal.abort())).verdict).toBe('unmeasured'); // cancelled before it came in
    expect(Date.now() - from).toBeLessThan(1_000);
    expect(HOSTS.map(x => h.running(x))).toEqual([0, 0, 0, 0]);
  });

  test('a host that could not measure (unreachable) moves the car on; a red stops at once; a thrown check gives the host back', async () => {
    const h = new PretscHosts(), seen: string[] = [];
    const via = (f: (host: string) => ShardResult) => h.run(HOSTS, fit, { deadlineMs: Date.now() + 2_000 }, async x => { seen.push(x); return f(x); }, () => {});
    expect((await via(x => (x === 'minim5' ? { verdict: 'unmeasured', detail: 'pre-tsc@minim5 rc=2', signature: 'tsc:2' } : green(x)))).detail).toContain('aws8');
    expect((await via(x => ({ verdict: 'red', detail: `pre-tsc@${x} rc=1`, signature: 'tsc:1' }))).verdict).toBe('red');
    expect(seen).toEqual(['minim5', 'aws8', 'minim5']);
    await expect(via(() => { throw new Error('gone'); })).rejects.toThrow('gone');
    expect(h.running('minim5')).toBe(0);
  });

  test('the host probe says occupied only while a type check process runs', () => {
    const ask = (found: number) => spawnSync('sh', ['-c', `pgrep() { return ${found}; }; ${TSC_OCCUPIED_PROBE}`], { encoding: 'utf8' }).stdout.trim();
    expect(ask(0)).toBe('1');
    expect(ask(1)).toBe('0');
  });
});

// The real door: livePorts().freshness.pretsc. Only `ssh` and the runner script are stand-ins; a host is a folder that notes who is inside.
test('livePorts: six cars at once through the live pre-tsc door never share a host, and pass over the one that is occupied', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pretsc-live-')), bin = join(root, 'bin'), log = join(root, 'log');
  const env: Record<string, string> = { RESOURCE_FACTS_LEDGER: join(root, 'world'), RESOURCE_FACTS_POLICY: join(root, 'absent'), ELANOUS_STATE_DIR: root,
    ELANOUS_STATE_DIR_SOURCE: 'explicit', PATH: `${bin}:${process.env.PATH}` };
  const saved = Object.keys(env).map(k => [k, process.env[k]] as const);
  const file = (path: string, text: string) => { writeFileSync(path, text); chmodSync(path, 0o755); };
  mkdirSync(bin); mkdirSync(join(root, 'tools')); mkdirSync(join(root, 'land-graph'));
  file(join(bin, 'ssh'), `#!/bin/bash\nn=$#; host="\${@:$((n-1)):1}"; case "\${@:$n}" in *'c|go) --noEmit'*) [ "$host" = one-a ] && echo 1 || echo 0;; *) printf '67108864\\n62914560\\n0\\n0\\n';; esac\n`);
  file(join(bin, 'zsh'), '#!/bin/bash\nexec bash "$@"\n');
  file(join(root, 'tools/enqueue-tsc-preflight.sh'), `h="\${LAND_TSC_HOSTS%% *}"; d="${root}/in-$h"\nif mkdir "$d" 2>/dev/null; then echo "$h" >> "${log}"; sleep 0.3; rmdir "$d"; else echo "SHARED $h" >> "${log}"; fi\necho "TSC_PREFLIGHT result=ok host=$h"\n`);
  Object.assign(process.env, env); resetResourceFactsCache();
  try {
    const hosts = ['one-a', 'one-b', 'one-c', 'one-d'], at = new Date().toISOString();
    recordWorldEvents(hosts.map(host => ({ event: 'world-actor' as const, at, by: 'loop:guardian', actor: { id: 'host:' + host, kind: 'host' as const, host, mode: 'owner' as const, registered: true, owner: 'RES',
      meta: { roles: ['gate'], preemptible: false, health: 'healthy', registryHealth: 'ready', factsAt: at, ncpu: 32, load1: 0, readiness: { at, verdict: 'ready', passed: ['base', 'pty_spawn'], failed: [] },
        diskFreeMb: 65536, capacity: { memGb: 64 }, memAvailGb: 60 } } })), env.RESOURCE_FACTS_LEDGER);
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
    policy.check.tscHosts = hosts.join(' '); policy.freshness.pretscHostFit = { ...fit, waitPollSec: 0.05 };
    const ports = livePorts(policy, { ...livePaths(), stateRoot: root, tools: join(root, 'tools'), ledgerFile: join(root, 'land-graph/train.jsonl') }, () => {});
    const got = await Promise.all([1, 2, 3, 4, 5, 6].map(pr =>
      ports.freshness!.pretsc({ pr, head: String(pr).repeat(40), files: ['a.ts'] } as never, 'c'.repeat(40), 'm'.repeat(40))));
    expect(got.map(r => `${r.verdict} ${r.detail.slice(0, 80)}`)).toEqual(got.map(() => expect.stringMatching(/^green /)));
    const ran = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    expect(ran).toHaveLength(6);
    expect(ran.filter(x => x.startsWith('SHARED') || x === 'one-a')).toEqual([]);
    expect(new Set(ran)).toEqual(new Set(['one-b', 'one-c', 'one-d']));
  } finally {
    for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    resetResourceFactsCache(); rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
