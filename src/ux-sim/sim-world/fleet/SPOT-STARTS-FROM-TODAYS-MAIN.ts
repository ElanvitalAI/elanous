// SPOT-STARTS-FROM-TODAYS-MAIN — a body on a spot fetches `origin main` from a copy on the spot's own disk, and gets the main of now.
// Real: the start of a mission and of a light body, the question to the spot, the push and four git repositories. Synthetic: the ssh hop and the body.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveFreshMain, missedAgain, spotsLackMain } from '../../../kit/fleet-conductor/fresh-main.js';
import { loadFleetConductorPolicy, readLedger, runConductorNode, runLaunchJob, type ConductorDeps, type ConductorPorts, type LaunchJob } from '../../../kit/fleet-conductor/graph-nodes.js';
import { git } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'SPOT-STARTS-FROM-TODAYS-MAIN', HOST = 'spot-1';
type Row = Record<string, unknown>;

function world(root: string, most?: number) {
  const at = (d: string) => join(root, d), seed = at('seed'), dir = at('state/loop-agents/fleet-conductor');
  mkdirSync(seed, { recursive: true }); mkdirSync(dir, { recursive: true });
  const commit = (text: string) => { writeFileSync(join(seed, 'part.txt'), text); git(seed, ['add', '.']); git(seed, ['commit', '-qm', text]); return git(seed, ['rev-parse', 'HEAD']).trim(); };
  git(seed, ['init', '-q', '-b', 'main']); const old = commit('at the install');
  for (const bare of ['origin.git', 'copy.git']) git(root, ['clone', '-q', '--bare', seed, at(bare)]);
  git(root, ['clone', '-q', at('copy.git'), at('host')]);
  const now = commit('landed since'); git(seed, ['push', '-q', at('origin.git'), 'main']);
  git(root, ['clone', '-q', at('origin.git'), at('hq')]);
  const hop = at('hop'); writeFileSync(hop, '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o700 });
  const shipped = loadFleetConductorPolicy();
  const policy = { ...shipped, placement: { ...shipped.placement, remoteRepo: at('host') }, ship: { ...shipped.ship, cwd: at('hq'), gitSsh: hop, repairSeedMaxBytes: most ?? shipped.ship.repairSeedMaxBytes } };
  /** What a body sees after its own `git fetch origin main`, and the base it was given */
  const starts: { main: string; base?: string }[] = [];
  const start = (base?: string) => { if (git(at('host'), ['remote', 'get-url', 'origin']).startsWith('/')) git(at('host'), ['fetch', '-q', 'origin', 'main']); starts.push({ main: git(at('host'), ['rev-parse', 'origin/main']).trim(), ...(base ? { base } : {}) }); };
  const ports = {
    freshMain: (host: string, heads: readonly string[], main?: string) => liveFreshMain(host, heads, policy, at('hq'), main),
    launchMission: () => { start(); return { ok: true, id: 'm-1' }; }, readMission: () => ({ status: 'running', id: 'm-1' }),
    launch: (_h: string, _b: string, goals: readonly { base?: string }[]) => { start(goals[0]!.base); return { ok: true, detail: 'launched' }; },
  } as unknown as ConductorPorts;
  const d: ConductorDeps = { now: new Date('2026-12-24T00:00:00Z'), dir, runId: 'sim', policy, ports };
  const launch = async (id: string, kind: 'mission' | 'subagent', head = now, market = 'spot', result = 'CHILD_RESULT', checked?: string) => {
    const goal = `${id}: repair it. Failure data: {"head":"${head}"}\n${result} ${id} done`;
    const job = { ticket: { id: 't', run: 'sim', pid: 1, at: '' }, batchId: `b-${starts.length}`, host: HOST, market, recovered: [], pinWhy: 'sim', ...(kind === 'mission'
      ? { missionArgs: { host: HOST, batchId: 'b', goal, launch: {}, repairPr: null, guard: null } } : { capsuleArgs: { host: HOST, batchId: 'b', goals: [{ id, goal, ...(checked ? { base: checked } : {}) }], env: {}, kind } }), ...(checked ? { main: checked } : {}) } as unknown as LaunchJob;
    return (await runLaunchJob(d, job)).result;
  };
  const events = (): Row[] => { const p = join(dir, 'events.jsonl'); return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map(x => JSON.parse(x) as Row) : []; };
  return { at, old, now, starts, launch, commit, events, copy: () => git(at('copy.git'), ['rev-parse', 'main']).trim() };
}

/** Whole placement rounds over three spots without the commit and, or not, one server that reads main itself. */
async function rounds(dir: string, home: boolean, n: number) {
  mkdirSync(dir, { recursive: true });
  const id = 'MAIN-TYPES-R', at = '2026-12-24T00:00:00.000Z', asked: string[] = [], started: string[] = [], spots = ['spot-1', 'spot-2', 'spot-3'];
  const goal = (name: string) => ({ id: name, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', title: name, done: 'green', route: 'goal', why: '', status: 'verified', attempts: 0, at, triedHosts: [], files: ['src/part.ts'], goal: `${name}: {"head":"${'a'.repeat(40)}"}` });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal(id) }, batches: {}, pregates: {} }));
  const ports = { boards: () => ['sim'], throughput: () => ({ lands: 1, target: 1 }), boardList: () => [], boardSet: () => true, brain: async () => null, mail: () => true, openPrs: () => [], readBatch: () => null,
    hosts: () => [...spots, ...(home ? ['home-1'] : [])], preemptible: (h: string) => spots.includes(h), market: (h: string) => spots.includes(h) ? 'spot' : 'local', githubLogin: (h: string) => !spots.includes(h),
    batchHost: (hostname: string) => ({ hostname, cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 60000 }), accountPin: () => ({ account: 'sim', why: 'sim' }),
    freshMain: (h: string) => { asked.push(h); return { main: 'b'.repeat(40), lacks: 'a'.repeat(40) }; }, launch: (h: string) => { started.push(h); return { ok: true, detail: 'launched' }; } } as unknown as ConductorPorts;
  let d!: ConductorDeps;
  for (let i = 0; i < n; i++) await runConductorNode('place', d = { now: new Date(Date.parse(at) + i * 300_000), dir, runId: `r${i}`, policy: loadFleetConductorPolicy(), ports });
  return { asked: asked.length, started, row: readLedger(d).goals[id]!, log: readFileSync(join(dir, 'events.jsonl'), 'utf8') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A body on a spot starts from the main that HQ has now',
  async run(ctx) {
    const at = (name: string) => join(ctx.universeRoot, name);
    // C1 a mission that repairs main: its own fetch brings the main of now. The second start has nothing to move.
    const a = world(at('mission')); await a.launch('FU-MAIN-A', 'mission'); await a.launch('FU-MAIN-A', 'mission');
    assert.deepEqual([a.starts, a.events().filter(e => e.kind === 'spot-main-moved').map(e => [e.from, e.to])], [[{ main: a.now }, { main: a.now }], [[a.old, a.now]]], JSON.stringify(a.events()));
    // C2 a light body stands on the commit it is given: for a repair of main that is this main. Another goal keeps the installed commit.
    const b = world(at('light')); await b.launch('MAIN-TYPES-B', 'subagent'); await b.launch('SOME-CELL', 'subagent');
    assert.deepEqual(b.starts, [{ main: b.now, base: b.now }, { main: b.now }]);
    // E1 more than the limit is not HQ's to send: the reason is kept, ordinary work starts as before, and a repair of main goes to another host.
    const c = world(at('big'), 1), ordinary = await c.launch('SOME-CELL', 'mission'), repair = await c.launch('FU-MAIN-C', 'mission'), known = await c.launch('FU-MAIN-C', 'mission', c.old);
    assert.deepEqual([ordinary.ok, repair.ok, repair.notStarted, known.ok, c.starts, c.copy()], [true, false, true, true, [{ main: c.old }, { main: c.old }], c.old], repair.detail);
    assert.match(repair.detail, /without the reported commit/); assert.match(String(c.events().find(e => e.kind === 'spot-main-behind')?.why), /bytes, over 1$/);
    // The text of a host without a login names its result in another way. It is the same goal.
    const shipped = await c.launch('FU-MAIN-C', 'mission', c.now, 'spot', 'CAPSULE_SHIP'); assert.deepEqual([shipped.ok, c.starts.length], [false, 2], shipped.detail);
    // E5 the host does not answer: that is said, and it is not taken for a host with its own login.
    const u = world(at('silent')); writeFileSync(u.at('hop'), '#!/bin/sh\necho gone >&2\nexit 255\n', { mode: 0o700 }); await u.launch('SOME-CELL', 'mission');
    assert.deepEqual([u.starts.length, u.events()[0]?.kind, u.events()[0]?.why], [1, 'spot-main-behind', 'its main was not read: gone']);
    await u.launch('MAIN-TYPES-U', 'subagent'); assert.deepEqual(u.starts[1], { main: u.old });   // no word in the place of a commit
    // E2 a host that asks the real remote itself, and one of ours, are left alone.
    const e = world(at('login')); git(e.at('host'), ['remote', 'set-url', 'origin', 'https://example.invalid/a.git']); await e.launch('FU-MAIN-E', 'mission');
    const f = world(at('local')); await f.launch('FU-MAIN-F', 'mission', f.now, 'local');
    assert.deepEqual([e.starts.length, e.copy(), e.events(), f.copy()], [1, e.old, [], f.old]);
    // E6 no spot has the commit: after two of them the repair starts on a server that reads main itself, and it asks no third spot.
    const t = await rounds(at('rounds'), true, 4); assert.deepEqual([t.asked <= 2, t.started, t.row.status, t.row.mainMissing], [true, ['home-1'], 'placed', undefined], `${t.asked} ${t.log.slice(-1500)}`);
    // There is no such server now: it waits with that reason, and no spot is asked again and again.
    const alone = await rounds(at('alone'), false, 6); assert.deepEqual([alone.asked, alone.started, alone.row.mainMissing?.n], [2, [], 2], alone.log.slice(-1500)); assert.match(alone.log, /reads main itself/);
    // An hour later, or with a new build out, their main may have moved: two of them are asked again, and it goes on so.
    const later = await rounds(at('later'), false, 15); assert.deepEqual([later.asked, later.row.mainMissing?.n], [4, 2], later.log.slice(-1500));
    const two = missedAgain(missedAgain(undefined, new Date(0), 60, 'one'), new Date(1), 60, 'one');
    assert.deepEqual([spotsLackMain(two, new Date(2), 60, 'one'), spotsLackMain(two, new Date(2), 60, 'two'), missedAgain(two, new Date(2), 60, 'two').n], [true, false, 1]);
    // E7 the goal was checked on a main that landed after HQ's last fetch: that commit goes to the host, not the one fetched last (12-30: three spots
    // refused at 03:01). When it cannot be sent, the body starts from the main that is there. A base somebody asked for is left as it is.
    const newer = (name: string, most?: number) => { const w = world(at(name), most), landed = w.commit('landed after the fetch'); git(w.at('hq'), ['fetch', '-q', w.at('seed'), 'main']); return { ...w, landed }; };
    const n = newer('checked'); await n.launch('FU-MAIN-N', 'subagent', n.now, 'spot', 'CHILD_RESULT', n.landed); await n.launch('SOME-CELL', 'subagent', n.now, 'spot', 'CHILD_RESULT', n.landed);
    assert.deepEqual([n.starts, n.copy()], [[{ main: n.landed, base: n.landed }, { main: n.landed, base: n.landed }], n.landed]);
    const m = newer('checked-big', 1); await m.launch('SOME-CELL', 'subagent', m.now, 'spot', 'CHILD_RESULT', m.landed); assert.deepEqual(m.starts, [{ main: m.old, base: m.old }]);
    // E3 a copy with a commit of its own is never written over.
    const g = world(at('own')); git(g.at('seed'), ['checkout', '-q', '--detach', g.old]); const own = g.commit('of its own'); git(g.at('seed'), ['push', '-q', g.at('copy.git'), 'HEAD:main']);
    await g.launch('SOME-CELL', 'mission'); assert.equal(g.copy(), own); assert.match(String(g.events()[0]?.why), /not on the main of HQ/);
    // E4 two starts at once: the other one moves it between the question and the push, and this one starts all the same.
    const h = world(at('race')); writeFileSync(h.at('hq/.git/hooks/pre-push'), `#!/bin/sh\nrm -f "$0"\nunset GIT_DIR GIT_WORK_TREE\ngit -C '${h.at('seed')}' push -q '${h.at('copy.git')}' main:main\n`, { mode: 0o700 });
    const both = await h.launch('FU-MAIN-H', 'mission'); assert.deepEqual([both.ok, h.starts, existsSync(h.at('hq/.git/hooks/pre-push'))], [true, [{ main: h.now }], false], both.detail);
    return { ok: true };
  },
}];
