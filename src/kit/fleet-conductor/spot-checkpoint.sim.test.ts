// SPOT-WORK-CHECKPOINT-TO-HQ — the scene (src/ux-sim/sim-world/fleet/spot-work-checkpoint.ts) over the REAL capsule snapshot, HQ pull ⊕
// resume and conductor nodes against real git repos · pack/expect registration · the pure rules. Literal expectations.
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simWorldScenarios } from '../../ux-sim/sim-world/fleet/spot-work-checkpoint';
import { rig } from '../../ux-sim/sim-world/fleet/spot-edge-conductor';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types';
import { checkpointMessage, parseCheckpointMessage, snapshotCheckpoint, parseInstanceAction, parseSpotCheckpointPolicy, pollInterruption, startCapsuleCheckpointer } from '../../worker/spot-checkpoint';
import { nodePull, readCheckpointState, readLedger, type ConductorPorts } from './graph-nodes';
import { conductorTestDir } from './conductor-test-dir.js';
import { checkpointPass, emptyCheckpointState, hostsDue, liveFetchCheckpoints, pruneCheckpoints, resumeFor, resumeGoalText, resumeRefOf, stuckPulls } from './spot-checkpoint-hq';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const shippedDoc = () => parse(readFileSync('graphs/policies/spot-checkpoint.yaml', 'utf8')) as Record<string, unknown>;
const shipped = () => parseSpotCheckpointPolicy(shippedDoc()).policy!;
const G = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

for (const s of simWorldScenarios) {
  test(`${s.id} → green`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'spot-ckpt-sim-')); dirs.push(universeRoot);
    const ctx = { world: 'fleet', scenarioId: s.id, seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {}, step: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await s.run(ctx)).toEqual({ ok: true });
  }, 60_000);
}

test('pack yaml ⊕ expect fragment ⊕ trigger ⊕ recipe name the scene and the pull', () => {
  const pack = parse(readFileSync('src/ux-sim/worlds/packs/fleet/spot-work-checkpoint.yaml', 'utf8')) as { world: string; scenarios: { id: string }[] };
  expect([pack.world, pack.scenarios.map(r => r.id)]).toEqual(['fleet', ['SPOT-WORK-CHECKPOINT-TO-HQ']]);
  const exp = JSON.parse(readFileSync('src/ux-sim/worlds/expect/fleet/spot-work-checkpoint.json', 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(Object.entries(exp.entries).map(([k, v]) => `${k}=${v.expect}`)).toEqual(['fleet/SPOT-WORK-CHECKPOINT-TO-HQ=green']);
  const trig = readGraphFile('graphs/triggers/spot-checkpoint.yaml') as { loop: { owner: string; trigger: { cron: string } }; nodes: { recipe?: string }[] };
  expect([trig.loop.owner, trig.loop.trigger.cron, trig.nodes[0]!.recipe]).toEqual(['GUARDIAN', '* * * * *', 'cmd:fleet-conductor-checkpoint']);
  const recipes = parse(readFileSync('graphs/triggers/recipes.yaml', 'utf8')) as Record<string, { command: string }>;
  expect(recipes['fleet-conductor-checkpoint']!.command).toContain('graph-nodes.ts checkpoint');
});

test('policy: shipped values · the store through the host layout · bad keys listed', () => {
  const p = shipped();
  expect([p.capsule.refPrefix, p.capsule.everyMin, p.hq.fetchRefPrefix, p.hq.everyMin, p.hq.noticeEveryMin, p.hq.resumeRefPrefix, p.hq.store])
    .toEqual(['refs/elanous-checkpoint/', 3, 'refs/spot-checkpoint/', 2, 0, 'refs/elanous-resume/', '~/elanous/hq/spot-checkpoints']);
  const doc = shippedDoc() as { capsule: Record<string, unknown>; hq: Record<string, unknown> };
  const bad = { ...doc, capsule: { ...doc.capsule, ref_prefix: 'refs/a/b/' }, hq: { ...doc.hq, resume_ref_prefix: 'heads', every_min: -1 } };
  expect(parseSpotCheckpointPolicy(bad).errors).toEqual(['capsule.ref_prefix: refs/<name>/ (one segment · trailing /)', 'hq.every_min: a number ≥ 0 is required', 'hq.resume_ref_prefix: refs/<name>/ (one segment · trailing /)']);
});

test('interruption notice: the EC2 body · 404 / junk / not EC2 = none', async () => {
  expect(parseInstanceAction('{"action": "terminate", "time": "2026-12-11T09:41:00Z"}')).toEqual({ action: 'terminate', time: '2026-12-11T09:41:00Z' });
  expect([parseInstanceAction('<html>404 - Not Found</html>'), parseInstanceAction('{"action":"reboot","time":"2026-12-11T09:41:00Z"}'), parseInstanceAction('')]).toEqual([null, null, null]);
  const p = shipped().capsule.interruption;
  const calls: string[] = [];
  const ok = await pollInterruption(p, async (url, init) => { calls.push(`${init.method ?? 'GET'} ${url} ${JSON.stringify(init.headers)}`); return url === p.tokenUrl ? { status: 200, text: async () => 'tok' } : { status: 200, text: async () => '{"action":"stop","time":"2026-12-11T09:41:00Z"}' }; });
  expect(ok).toEqual({ action: 'stop', time: '2026-12-11T09:41:00Z' });
  expect(calls).toEqual([`PUT ${p.tokenUrl} {"X-aws-ec2-metadata-token-ttl-seconds":"60"}`, `GET ${p.actionUrl} {"X-aws-ec2-metadata-token":"tok"}`]);
  expect(await pollInterruption(p, async (url) => (url === p.tokenUrl ? { status: 200, text: async () => 't' } : { status: 404, text: async () => 'nf' }))).toBe(null);
  expect(await pollInterruption(p, async () => { throw new Error('EHOSTUNREACH'); })).toBe(null);
});

test('capsule loop: the notice snapshots once, forced · later polls do not repeat it', async () => {
  const ticks: Array<{ ms: number; fn: () => void }> = [];
  const snaps: string[] = []; const lines: string[] = [];
  const own = shipped().capsule, policy = { ...own, interruption: { ...own.interruption, noticeFile: '/nonexistent/spot/notice.json' } }; // the tests' host can be a spot
  const loop = startCapsuleCheckpointer({ policy, emit: l => lines.push(l),
    snapshot: (reason, force) => { snaps.push(`${reason}|${force}`); return { ref: 'r', head: 'h', line: `CHECKPOINT ${reason}` }; },
    poll: async () => ({ action: 'terminate', time: 't' }), timers: { every: (ms, fn) => { ticks.push({ ms, fn }); return () => undefined; } } });
  expect(ticks.map(t => t.ms)).toEqual([180_000, 1_000]);
  ticks[1]!.fn(); await Promise.resolve(); await Promise.resolve();
  ticks[1]!.fn(); await Promise.resolve();
  expect(snaps).toEqual(['interruption-notice action=terminate time=t|true']);
  expect(loop.noticed()).toEqual({ action: 'terminate', time: 't' });
  expect(lines).toEqual(['INTERRUPTION-NOTICE action=terminate time=t', 'CHECKPOINT interruption-notice action=terminate time=t']);
});

test('checkpoint message round trip', () => {
  expect(parseCheckpointMessage(checkpointMessage('X-1', 'interval', 'a'.repeat(40)))).toEqual({ goal: 'X-1', reason: 'interval', base: 'a'.repeat(40) });
});

test('CHECKPOINT-PULL-FAST: a pull never reads the HQ repository\'s other refs and reads every message in one git call', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-ckpt-fast-')); dirs.push(root);
  const [hq, spot, store, trace] = ['hq', 'spot', 'store', 'trace'].map(n => join(root, n)) as [string, string, string, string];
  const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, ...G } }).trim();
  execFileSync('git', ['init', '-q', '-b', 'main', hq]);
  git(hq, 'commit', '-q', '--allow-empty', '-m', 'first');
  const base = git(hq, 'rev-parse', 'HEAD');
  for (let i = 0; i < 30; i++) git(hq, 'update-ref', `refs/remotes/origin/other-${i}`, git(hq, 'commit-tree', 'HEAD^{tree}', '-p', base, '-m', `other ${i}`));
  execFileSync('git', ['clone', '-q', hq, spot]);
  const heads = [1, 2, 3].map(i => { const h = git(spot, 'commit-tree', 'HEAD^{tree}', '-p', base, '-m', checkpointMessage(`G-${i}`, `why ${i}`, base)); git(spot, 'update-ref', `refs/elanous-checkpoint/G-${i}`, h); return h; });
  const old = process.env.GIT_TRACE; process.env.GIT_TRACE = trace;
  try {
    expect(liveFetchCheckpoints('spot-a', { policy: shipped(), storeAbs: store, objectsFromAbs: hq, remoteRepo: 'x', url: () => spot }))
      .toEqual({ ok: true, refs: heads.map((head, i) => ({ goal: `G-${i + 1}`, head, base, reason: `why ${i + 1}` })) });
  } finally { if (old === undefined) delete process.env.GIT_TRACE; else process.env.GIT_TRACE = old; }
  const lines = readFileSync(trace, 'utf8').split('\n');
  const alternate = lines.filter(l => l.includes('run_command:') && l.includes(`--git-dir=`) && l.includes('for-each-ref'));
  expect(alternate.length).toBeGreaterThan(0);
  expect(alternate.filter(l => !l.trimEnd().replace(/'/g, '').endsWith('refs/heads/main'))).toEqual([]);
  expect(lines.filter(l => /built-in: git log\b/.test(l))).toEqual([]);
});

test('HQ pull: due hosts (notice first) · only goals still placed there · failure named · resume only for a host fault on another host', () => {
  const hq = shipped().hq;
  const now = new Date('2026-12-11T12:00:00Z');
  const ledger = {
    batches: { b1: { host: 'spot-a', state: 'placed', ship: true, goals: ['G1', 'G2'] }, b2: { host: 'spot-b', state: 'placed', ship: true, goals: ['G3'] },
      b3: { host: 'perm', state: 'placed', goals: ['G4'] }, b4: { host: 'spot-c', state: 'placed', ship: true, goals: ['G5'] } },
    goals: { G1: { status: 'placed', host: 'spot-a' }, G2: { status: 'done', host: 'spot-a' }, G3: { status: 'placed', host: 'spot-b' }, G5: { status: 'placed', host: 'spot-c' } },
  };
  const s = emptyCheckpointState();
  s.hosts['spot-c'] = { pulledAt: '2026-12-11T11:59:00Z', ok: true };
  expect(hostsDue(ledger, s, hq, now, { goingAway: h => h === 'spot-b' })).toEqual(['spot-b', 'spot-a']);
  const r = checkpointPass({ ledger, state: s, policy: hq, now, ports: { goingAway: h => h === 'spot-b',
    fetchCheckpoints: h => (h === 'spot-a' ? { ok: true, refs: [{ goal: 'G1', head: '1'.repeat(40), base: null, reason: 'interval' }, { goal: 'G2', head: '2'.repeat(40), base: null, reason: 'interval' }] }
      : { ok: false, detail: 'ssh: Connection timed out' }) } });
  expect([r.pulled, r.failed, r.events.map(e => `${e.kind}:${String(e.cell ?? e.host)}`)]).toEqual([['spot-a'], ['spot-b'], ['checkpoint-pull-failed:spot-b', 'checkpoint:G1']]);
  expect(Object.keys(s.goals)).toEqual(['G1']);
  expect([resumeFor(s, { id: 'G1', cls: 'infra' }, 'perm')?.head, resumeFor(s, { id: 'G1', cls: 'infra' }, 'spot-a'), resumeFor(s, { id: 'G1', cls: 'tool-budget' }, 'perm')])
    .toEqual(['1'.repeat(40), null, null]);
  const ck = s.goals.G1!;
  expect(resumeRefOf(hq, ck)).toBe('refs/elanous-resume/G1/111111111111');
  expect(resumeGoalText(hq, ck, 'GOAL').split('\n').at(-1)).toBe('GOAL');
  expect(resumeGoalText(hq, ck, 'GOAL')).toContain(`git merge --ff-only ${'1'.repeat(40)}`);
  expect(pruneCheckpoints(s, { batches: {}, goals: { G1: { status: 'done' } } })).toEqual(['G1']);
});

test('snapshot (real git): same tree on a new HEAD is a new checkpoint · back at base drops the ref · the agent index is untouched', () => {
  const dir = conductorTestDir('spot-ckpt-snap-'); dirs.push(dir);
  const g = (args: readonly string[], env: Record<string, string> = {}) => execFileSync('git', [...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...G, ...env } });
  g(['init', '-q', '-b', 'main']); writeFileSync(join(dir, 'r.md'), 'r\n'); g(['add', '-A']); g(['commit', '-q', '-m', 'base']);
  const base = g(['rev-parse', 'HEAD']).trim();
  const snap = (force = false) => snapshotCheckpoint({ goalId: 'G', baseSha: base, reason: 'interval', refPrefix: 'refs/elanous-checkpoint/', git: g, tmpIndex: join(dir, '.git', 'ck-index'), force });
  expect(snap().line).toBe('nothing to checkpoint');
  writeFileSync(join(dir, 'x.ts'), '1\n');
  const first = snap();
  expect(first.line.startsWith('CHECKPOINT G ref=refs/elanous-checkpoint/G head=')).toBe(true);
  expect(g(['status', '--porcelain']).trim()).toBe('?? x.ts');   // the agent's own index never saw the private add
  expect(snap().line).toBe('checkpoint unchanged');
  g(['add', '-A']); g(['commit', '-q', '-m', 'x']);               // same content, now committed: a new HEAD
  const second = snap();
  expect([second.head !== null, second.head !== first.head, g(['rev-parse', 'refs/elanous-checkpoint/G^1']).trim() === g(['rev-parse', 'HEAD']).trim()]).toEqual([true, true, true]);
  g(['reset', '-q', '--hard', base]); rmSync(join(dir, 'x.ts'), { force: true });
  expect(snap().line).toBe('CHECKPOINT G ref=refs/elanous-checkpoint/G dropped (back at base)');
  expect(g(['for-each-ref', 'refs/elanous-checkpoint/']).trim()).toBe('');
});

test('capsule loop: a poll answer that lands after stop() never snapshots', async () => {
  const ticks: Array<() => void> = []; const snaps: string[] = [];
  let answer!: (n: { action: string; time: string }) => void;
  const loop = startCapsuleCheckpointer({ policy: shipped().capsule, emit: () => {}, snapshot: (r) => { snaps.push(r); return { ref: null, head: null, line: '' }; },
    poll: () => new Promise(res => { answer = res; }), timers: { every: (_ms, fn) => { ticks.push(fn); return () => undefined; } } });
  ticks[1]!(); loop.stop(); answer({ action: 'terminate', time: 't' }); await Promise.resolve(); await Promise.resolve();
  expect([snaps, loop.noticed()]).toEqual([[], null]);
});

test('HQ pull: a just-lost host is still pulled (after_lost_min) and its goal\'s last checkpoint kept · a dropped ref drops the row · oldest pull first', () => {
  const hq = shipped().hq;
  const now = new Date('2026-12-11T12:00:00Z');
  const ledger = { batches: { b1: { host: 'spot-a', state: 'lost', ship: true, goals: ['G1'], lostAt: '2026-12-11T11:55:00Z' },
    b2: { host: 'spot-old', state: 'lost', ship: true, goals: ['G9'], lostAt: '2026-12-11T10:00:00Z' },
    b3: { host: 'spot-b', state: 'placed', ship: true, goals: ['G2'] }, b4: { host: 'spot-c', state: 'placed', ship: true, goals: ['G3'] } },
    goals: { G1: { status: 'verified', host: 'spot-a' }, G2: { status: 'placed', host: 'spot-b' }, G3: { status: 'placed', host: 'spot-c' } } };
  const s = emptyCheckpointState();
  s.hosts['spot-b'] = { pulledAt: '2026-12-11T11:50:00Z', ok: false, why: 'timeout' };
  s.hosts['spot-c'] = { pulledAt: '2026-12-11T11:40:00Z', ok: true };
  s.goals.G3 = { host: 'spot-c', goal: 'G3', ref: 'x', head: '3'.repeat(40), base: null, reason: 'interval', at: '2026-12-11T11:40:00Z' };
  expect(hostsDue(ledger, s, hq, now, { goingAway: () => false })).toEqual(['spot-a', 'spot-c', 'spot-b']);
  const r = checkpointPass({ ledger, state: s, policy: hq, now, ports: { goingAway: () => false,
    fetchCheckpoints: h => ({ ok: true, refs: h === 'spot-a' ? [{ goal: 'G1', head: '1'.repeat(40), base: null, reason: 'interruption-notice action=terminate time=t' }] : [] }) } });
  expect(r.events.map(e => `${e.kind}:${String(e.cell)}`)).toEqual(['checkpoint-notice:G1', 'checkpoint-dropped:G3']);
  expect(Object.keys(s.goals)).toEqual(['G1']);
});

test('HQ pull under notice on two hosts: the first fetch times out → the second is deferred this tick and pulled FIRST on the next', () => {
  const hq = shipped().hq;
  const ledger = { batches: { b1: { host: 'spot-a', state: 'placed', ship: true, goals: ['GA'] }, b2: { host: 'spot-b', state: 'placed', ship: true, goals: ['GB'] } },
    goals: { GA: { status: 'placed', host: 'spot-a' }, GB: { status: 'placed', host: 'spot-b' } } };
  const s = emptyCheckpointState();
  let ms = 0; const order: string[] = [];
  const ports = { goingAway: () => true, clock: () => ms,
    fetchCheckpoints: (h: string) => { order.push(h); if (h === 'spot-a') { ms += hq.timeoutSec * 1000 + hq.budgetSec * 1000; return { ok: false as const, detail: 'timeout' }; }
      return { ok: true as const, refs: [{ goal: 'GB', head: 'b'.repeat(40), base: null, reason: 'interruption-notice action=terminate time=t' }] }; } };
  const t1 = checkpointPass({ ledger, state: s, policy: hq, now: new Date('2026-12-11T12:00:00Z'), ports });
  // the next tick is the next minute: the clock keeps running (each tick measures its own budget from its own start)
  const t2 = checkpointPass({ ledger, state: s, policy: hq, now: new Date('2026-12-11T12:01:00Z'), ports });
  expect([t1.failed, t1.deferred, t2.pulled, order]).toEqual([['spot-a'], ['spot-b'], ['spot-b'], ['spot-a', 'spot-b', 'spot-a']]);
  // the notice host B was pulled within 2 ticks (≤ 2 min) — inside EC2's 2-minute notice — despite A timing out every time
  expect(s.goals.GB?.reason).toBe('interruption-notice action=terminate time=t');
});

test('CHECKPOINT-NAMES-LIVE-MAIN: a new server sends its own work only, also while HQ\'s own main stands still', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-ckpt-live-')); dirs.push(root);
  const [hq, spot, store] = ['hq', 'spot', 'store'].map(n => join(root, n)) as [string, string, string];
  const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, ...G } }).trim();
  execFileSync('git', ['init', '-q', '-b', 'main', hq]);
  git(hq, 'commit', '-q', '--allow-empty', '-m', 'where the branch stands still');
  let tip = git(hq, 'rev-parse', 'HEAD');
  for (let i = 0; i < 20; i++) tip = git(hq, 'commit-tree', 'HEAD^{tree}', '-p', tip, '-m', `landed ${i}`);
  git(hq, 'update-ref', 'refs/remotes/origin/main', tip);
  execFileSync('git', ['init', '-q', '-b', 'main', spot]);
  git(spot, 'fetch', '-q', hq, 'refs/remotes/origin/main:refs/remotes/origin/main');
  const head = git(spot, 'commit-tree', `${tip}^{tree}`, '-p', tip, '-m', checkpointMessage('G-1', 'interval', tip));
  git(spot, 'update-ref', 'refs/elanous-checkpoint/G-1', head);
  expect(liveFetchCheckpoints('spot-a', { policy: shipped(), storeAbs: store, objectsFromAbs: hq, remoteRepo: 'x', url: () => spot }))
    .toMatchObject({ ok: true, refs: [{ goal: 'G-1', head }] });
  const held = Object.fromEntries(git(store, 'count-objects', '-v').split('\n').map(l => l.split(': ')));
  expect(Number(held.count) + Number(held['in-pack'])).toBe(1);   // the checkpoint commit · with refs/heads/main alone the 20 landed ones come again
});

test('HQ pull (real git fetch into the bare store): a ref deleted on the spot is pruned from the store and its row dropped', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-ckpt-fetch-')); dirs.push(root);
  const spot = join(root, 'spot'); const hqCo = join(root, 'hq'); const store = join(root, 'store');
  const g = (cwd: string, args: readonly string[]) => execFileSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...G } });
  execFileSync('mkdir', ['-p', spot, hqCo]);
  g(spot, ['init', '-q', '-b', 'main']); writeFileSync(join(spot, 'r.md'), 'r\n'); g(spot, ['add', '-A']); g(spot, ['commit', '-q', '-m', 'base']);
  g(hqCo, ['init', '-q', '-b', 'main']);
  const base = g(spot, ['rev-parse', 'HEAD']).trim();
  writeFileSync(join(spot, 'w.ts'), 'w\n');
  const snap = snapshotCheckpoint({ goalId: 'GX', baseSha: base, reason: 'interval', refPrefix: 'refs/elanous-checkpoint/', tmpIndex: join(root, 'idx'),
    git: (args, env = {}) => execFileSync('git', [...args], { cwd: spot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...G, ...env } }) });
  const policy = { ...shipped(), hq: { ...shipped().hq, store } };
  const fetch = () => liveFetchCheckpoints('spot-x', { policy, storeAbs: store, objectsFromAbs: hqCo, remoteRepo: '~/fleet-repo', url: () => spot });
  const first = fetch();
  expect(first).toEqual({ ok: true, refs: [{ goal: 'GX', head: snap.head!, base, reason: 'interval' }] });
  const ledger = { batches: { b: { host: 'spot-x', state: 'placed', ship: true, goals: ['GX'] } }, goals: { GX: { status: 'placed', host: 'spot-x' } } };
  const s = emptyCheckpointState();
  checkpointPass({ ledger, state: s, policy: policy.hq, now: new Date('2026-12-11T12:00:00Z'), ports: { goingAway: () => false, fetchCheckpoints: () => first } });
  expect(Object.keys(s.goals)).toEqual(['GX']);
  rmSync(join(spot, 'w.ts'));
  expect(snapshotCheckpoint({ goalId: 'GX', baseSha: base, reason: 'interval', refPrefix: 'refs/elanous-checkpoint/', tmpIndex: join(root, 'idx2'),
    git: (args, env = {}) => execFileSync('git', [...args], { cwd: spot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...G, ...env } }) }).line)
    .toBe('CHECKPOINT GX ref=refs/elanous-checkpoint/GX dropped (back at base)');
  const second = fetch();
  expect(second).toEqual({ ok: true, refs: [] });
  const r = checkpointPass({ ledger, state: s, policy: policy.hq, now: new Date('2026-12-11T12:05:00Z'), ports: { goingAway: () => false, fetchCheckpoints: () => second } });
  expect([r.events.map(e => e.kind), Object.keys(s.goals), g(store, ['for-each-ref']).trim()]).toEqual([['checkpoint-dropped'], [], '']);
});

test('CHECKPOINT-PULL-STUCK-TOLD: failures in a row are counted from the first · a read ends them · a server without work is forgotten', () => {
  const hq = shipped().hq, at = (min: number) => new Date(Date.UTC(2026, 11, 24, 3, min));
  const ledger = { batches: { b1: { host: 'spot-a', state: 'placed', ship: true, goals: ['G1'] } }, goals: { G1: { status: 'placed', host: 'spot-a' } } };
  const s = emptyCheckpointState();
  let up = false;
  const pull = (min: number) => checkpointPass({ ledger, state: s, policy: hq, now: at(min), ports: { goingAway: () => false,
    fetchCheckpoints: () => (up ? { ok: true, refs: [] } : { ok: false, detail: 'fetch: timed out' }) } }).events.map(e => e.kind);
  const stuck = (min: number, l: Parameters<typeof stuckPulls>[0] = ledger) => stuckPulls(l, s, hq, at(min)).map(x => [x.host, x.failed, x.since, x.why]);
  pull(0); pull(10);
  expect(stuck(10)).toEqual([]);
  pull(20);
  expect(stuck(20)).toEqual([['spot-a', 3, at(0).toISOString(), 'fetch: timed out']]);
  s.hosts['spot-a']!.told = true; pull(30);
  expect([stuck(30)[0]![1], s.hosts['spot-a']!.told]).toEqual([4, true]);   // one letter for the whole row
  up = true;
  expect(pull(40)).toEqual(['checkpoint-pull-back']);
  expect([stuck(40), s.hosts['spot-a']!.failed]).toEqual([[], undefined]);
  up = false; pull(50);
  expect(stuck(50, { batches: {}, goals: {} })).toEqual([]);
  expect(s.hosts['spot-a']).toBeUndefined();
});

test('CHECKPOINT-PULL-STUCK-TOLD: the minute pull sends GUARDIAN one letter for the whole row, a refused letter goes again, and the goal stays where it is', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-ckpt-stuck-')); dirs.push(root);
  const letters: string[] = []; let up = false, back = false;
  const r = rig(root, 'CELL', () => true, {
    fetchCheckpoints: () => (up ? { ok: true, refs: [] } : { ok: false, detail: 'fetch: timed out' }),
    mail: (key: string, _from: string, to: string) => letters.push(`${to} ${key}`) > 1,   // the first letter is refused
    drain: () => (back ? { signal: 'interrupt', time: '2026-12-24T04:30:00Z' } : null),
  } as unknown as Partial<ConductorPorts>, shipped());
  const deps = (min: number) => r.d(new Date(Date.UTC(2026, 11, 24, 3, min)));
  const l = readLedger(deps(0));
  Object.assign(l.goals.CELL!, { status: 'placed', host: 'spot-a', batch: 'b1' });
  l.batches.b1 = { id: 'b1', host: 'spot-a', at: deps(0).now.toISOString(), goals: ['CELL'], state: 'placed', ship: true } as unknown as typeof l.batches[string];
  writeFileSync(join(r.dir, 'ledger.json'), JSON.stringify(l));
  const row = (min: number) => readCheckpointState(deps(min)).hosts['spot-a'];
  for (const min of [0, 10, 20]) nodePull(deps(min));
  expect([row(20)!.stuck, row(20)!.told]).toEqual([true, undefined]);   // the page names it although the letter was refused
  for (const min of [30, 40, 50]) nodePull(deps(min));
  const key = `GUARDIAN checkpoint-pull-stuck:spot-a:${deps(0).now.toISOString()}`;
  expect(letters).toEqual([key, key]);
  expect(readCheckpointState(deps(50)).hosts['spot-a']).toMatchObject({ failed: 6, told: true });
  expect(readLedger(deps(50)).goals.CELL).toMatchObject({ status: 'placed', host: 'spot-a' });
  back = true; nodePull(deps(53));
  expect([row(53)!.stuck, letters.length]).toEqual([undefined, 2]);   // the cloud takes the server back: the page is quiet, its goals move
  back = false; up = true; nodePull(deps(56));
  expect(row(56)).toEqual({ pulledAt: deps(56).now.toISOString(), ok: true, refs: 0 });
});

test('a checkpoint note never follows a different commit or survives a missing note', () => {
  const hq = shipped().hq, s = emptyCheckpointState();
  const ledger = { batches: { b: { host: 'spot-a', state: 'placed', ship: true, goals: ['G1'] } }, goals: { G1: { status: 'placed', host: 'spot-a' } } };
  let refs: { goal: string; head: string; base: null; reason: null; note?: { v: 1; goal: string; plan: string } }[] = [];
  const pull = (minute: number) => checkpointPass({ ledger, state: s, policy: hq, now: new Date(Date.UTC(2026, 11, 24, 0, minute)), ports: { goingAway: () => true, fetchCheckpoints: () => ({ ok: true, refs }) } });
  refs = [{ goal: 'G1', head: '1'.repeat(40), base: null, reason: null, note: { v: 1, goal: 'G1', plan: 'old' } }]; pull(0);
  refs = [{ goal: 'G1', head: '2'.repeat(40), base: null, reason: null }]; pull(1);
  expect(s.goals.G1?.note).toBeUndefined();
  refs = [{ goal: 'G1', head: '2'.repeat(40), base: null, reason: null, note: { v: 1, goal: 'G1', plan: 'new' } }]; pull(2);
  refs = [{ goal: 'G1', head: '2'.repeat(40), base: null, reason: null }]; pull(3);
  expect(s.goals.G1?.note).toBeUndefined();
});
