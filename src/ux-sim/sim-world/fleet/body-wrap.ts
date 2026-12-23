// BODY-WRAP — the real graph, runner, ARG append and policy walk the steps around a body. The nine stops of 12-22 are replayed with the
// words the fleet recorded; whether a repair works is assumed (`cure`), so the count says which stops the graph can reach, not that a
// real body would succeed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { bodyWrapLive, markFolder, restoreFolder, runBodyWrap, wrapLaunchEnv, WRAP_STEPS, type WrapAct, type WrapRow, type WrapStep } from '../../../worker/body-wrap.js';
import type { SimWorldScenario } from '../types.js';

const ALL: WrapAct[] = ['body', 'retry', 'seat', 'prepare', 'continue', 'evidence', 'collect'];
/** What the hook handed back before #50678: only passing tests, and a rule name that was not the cause. */
const UNNAMED = 'harvest-autopsy — push refused.\ntest scripts/ratchets/always-ratchets.test.ts test/rules-contract.test.ts\n(pass) feature maturity across surfaces > each existing PWA page has exactly one PWA grade [1.33ms]\nPOLICY-CONSTANTS: Move values to graphs/policies YAML and clamp on read.';
const NAMED = 'harvest-autopsy — push refused.\n(fail) sim > a rule this change breaks [2.10ms]';
interface Stop { readonly id: string; readonly step: WrapStep; readonly words: string; /** The act that would remove it; absent = none known. */ readonly cure?: WrapAct }
const NINE: readonly Stop[] = [
  { id: '17018', step: 'work', words: 'interim: budget exhausted after locating the defect — fix, scene, tests, commit and push still to do.', cure: 'continue' },
  { id: '17012', step: 'push', words: UNNAMED, cure: 'body' }, { id: '17013', step: 'push', words: UNNAMED, cure: 'body' },
  { id: '17023', step: 'push', words: UNNAMED, cure: 'body' }, { id: '17025', step: 'push', words: UNNAMED, cure: 'body' },
  { id: '17036', step: 'pr', words: 'Error: HQ shipment refused after 1 attempt(s); branch kept on sim-spot: shipment-peer-mismatch', cure: 'collect' },
  { id: '16974', step: 'pr', words: 'draft PR 생성 실패: base 브랜치 026d81f81c484f1f08d3f9562a2694f4612bd530 가 origin 에 없다 — 먼저 push 하거나 origin 브랜치를 base 로 지정하라', cure: 'prepare' },
  { id: '17014', step: 'push', words: 'workspace-requires-child-harness: subagent result not exported, security files changed: secret:src/secret/static-lease.ts', cure: 'body' },
  { id: '16989', step: 'work', words: 'implement-abort=no-diff' },
];
/** One stop. The cure works when it is applied; a body can only repair an error it is shown. */
async function walk(stops: Stop | readonly Stop[], o: { acts?: WrapAct[]; heals?: boolean; minutes?: number; turnsEach?: number; back?: boolean } = {}) {
  const left = [stops].flat(), rows: WrapRow[] = [], asks: string[] = [];
  let undone = 0, clock = 1, turns = 0;
  const r = await runBodyWrap({
    acts: o.acts ?? ALL, record: row => rows.push(row), undo: async () => { undone++; return o.back !== false; }, now: () => clock, turns: () => turns,
    step: async name => left.find(s => s.step === name)?.words ?? null,
    repair: async (refusal, ask) => {
      asks.push(ask); clock += (o.minutes ?? 1) * 60_000; turns += o.turnsEach ?? 1;
      const i = left.findIndex(s => s.step === refusal.step);
      if (o.heals !== false && left[i]!.cure === refusal.act && (refusal.act !== 'body' || /^\(fail\)|error TS\d+/mu.test(ask))) left.splice(i, 1);
      return null;
    },
  });
  return { ...r, rows, asks, undone, repaired: rows.filter(x => x.step === 'repair').map(x => `${x.code}:${x.why}`) };
}
const passed = async (stops: readonly Stop[], acts?: WrapAct[]) => (await Promise.all(stops.map(async s => (await walk(s, { acts })).ok ? [s.id] : []))).flat();
/** One placing of four goals over hosts that all have a mission door. `lightHosts`: so many of them, the last ones, take subagents. */
async function placeNamed(root: string, name: string, only: string, o: { hosts?: number; light?: boolean; share?: number; live?: string; ceiling?: string; security?: string; tags?: string[]; lightHosts?: number; rows?: Record<string, object>; atOnce?: string } = {}) {
  const { hosts = 4, light = true, live = '1', ceiling = '3' } = o, share = o.share ?? 0;
  const state = join(root, name), dir = join(state, 'loop-agents', 'fleet-conductor'), now = new Date('2026-12-23T00:00:00.000Z'), ids = ['A', 'B', 'C', 'D'], loaded = loadFleetConductorPolicy();
  mkdirSync(dir, { recursive: true });
  for (const [key, value] of [['body-wrap.yaml#live', live], ['body-wrap.yaml#only_goal', only], ...(o.atOnce ? [['body-wrap.yaml#next_at_once', o.atOnce] as const] : []), ...(light ? [['capsule-isolation.yaml#capsule.isolation.max_subagent_level', ceiling] as const] : [])] as const) { const r = await setOpsValue({ key, value, by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot: state }); assert.ok(r.ok, r.error); }
  // Missions did better on this class of host, as in the fleet of 12-23: the plan sends every goal to a mission.
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: Object.fromEntries(ids.map(id => [id, { id, title: `${id} \`src/worker/body-wrap.ts\``, done: 'the part is made', version: 'sim', kind: 'implement', world: 'fleet',
    priority: 'P0', route: 'goal', why: '', status: 'verified', at: now.toISOString(), attempts: 0, triedHosts: [], goal: 'Make the part in src/worker/body-wrap.ts, shown by src/worker/body-wrap.test.ts', isolationTags: o.tags ?? ['verb:make'], files: [`src/worker/${id}.ts`],
      ...(o.security === id ? { contract: { core: [{ id: 'C1', claim: 'a key', security4: 'secret', proof: { kind: 'sim', ref: 'x', status: 'new' } }] } } : {}), ...o.rows?.[id] }])),
  batches: Object.fromEntries(([['mission', 50], ['capsule', 6]] as const).map(([path, good]) => { const old = Array.from({ length: 100 }, (_, i) => `${path}-${i}`); return [path, { id: path, host: 'old', at: now.toISOString(), finishedAt: now.toISOString(), state: 'harvested', account: null,
    goals: old, executionPath: path, hostClass: 'local', goalKinds: Object.fromEntries(old.map(o => [o, 'implement'])), produced: Object.fromEntries(old.slice(0, good).map((o, i) => [o, `pr:${path === 'mission' ? 1 : 2}${i + 1}`])) }]; })) }));
  const walks: string[] = [], missions: string[] = [], subagents: string[] = [];
  const ports: Partial<ConductorPorts> = { hosts: () => ids.slice(0, hosts).map(i => `pad-${i}`), missionAvailable: () => ({ door: 'native', why: 'sim' }), accountPin: () => ({ account: null, why: 'sim' }), mail: () => true,
    ...(light ? { batchHost: (hostname: string) => Number(hostname.at(-1)!.charCodeAt(0)) - 65 < hosts - (o.lightHosts ?? hosts) ? null : { hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 } } : {}),
    launch: (_host, _batch, goals, env, kind) => { (kind === 'subagent' ? subagents : walks).push(...goals.map(g => `${g.id}${bodyWrapLive(g.id!, env) ? '' : ' unwrapped'}`)); return { ok: true, detail: 'sim' }; },
    launchMission: (...sent: unknown[]) => { missions.push(ids.find(id => JSON.stringify(sent).includes(`"id":"${id}"`)) ?? '?'); return { ok: true, id: `m${missions.length}` } as never; } };
  const d = { dir, now, runId: name, ports: ports as ConductorPorts, policy: { ...loaded, placement: { ...loaded.placement, batchGoalsUnmeasured: 1 }, yield: { ...loaded.yield, explorationShare: 0, subagentShare: share } } };
  await runConductorNode('execution', d as never); nodePlace(d as never);
  return { walks: walks.sort().join(), missions: missions.length, ...(light ? { subagents: subagents.map(s => share ? s[0] : s).sort().join() } : {}),
    ...(o.lightHosts === 0 ? { waits: (JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: Record<string, { wait?: { code: string } }> }).goals.A!.wait?.code } : {}) };
}
const scene = (id: string, title: string, body: (root: string) => Promise<Record<string, unknown> | void>): SimWorldScenario => ({ id, title, async run(ctx) {
  try { ctx.recorder.event('body-wrap', (await body(ctx.universeRoot)) ?? {}); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the walk differs', diff: String(error).slice(0, 1500) }; }
} });

export const simWorldScenarios: SimWorldScenario[] = [
  scene('BODY-WRAP-NINE-STOPS', 'The nine stops of 12-22: how many the graph can carry on without ARG, with it, and when the refusal names its error', async () => {
    const off = await passed(NINE, []), on = await passed(NINE), named = await passed(NINE.map(s => s.words === UNNAMED ? { ...s, words: NAMED } : s));
    assert.deepEqual([off, on, named], [[], ['17018', '17036', '16974'], ['17018', '17012', '17013', '17023', '17025', '17036', '16974']]);
    return { off: off.length, on: on.length, named: named.length, of: NINE.length };
  }),
  scene('BODY-WRAP-CLEAN', 'A body nothing stops walks every step once and repairs nothing', async () => {
    const r = await walk([]);
    assert.deepEqual([r.ok, r.rows.map(x => x.step), r.repairs], [true, [...WRAP_STEPS], 0], r.why);
  }),
  scene('BODY-WRAP-NEVER', 'A refused security file is not repaired even though a body could; an unknown stop goes up with its words', async () => {
    const security = await walk(NINE.find(s => s.id === '17014')!), unknown = await walk(NINE.find(s => s.id === '16989')!);
    assert.deepEqual([security.ok, security.repairs, security.refusal?.code], [false, 0, 'security']);
    assert.deepEqual([unknown.ok, unknown.repairs, unknown.refusal?.words], [false, 0, 'implement-abort=no-diff']);
  }),
  scene('BODY-WRAP-NO-EFFECT', 'A repair that removes no error is undone, the next one is told, and the third is not made', async () => {
    const r = await walk({ id: 'x', step: 'push', words: 'a.ts(1,1): error TS2322: bad', cure: 'body' }, { heals: false });
    assert.deepEqual([r.ok, r.repaired, r.undone], [false, ['type-error:body', 'type-error:body'], 2], r.why);
    assert.match(r.asks[1]!, /Tried before: type-error: body, no error gone, undone/u);
    assert.equal(r.run.path.at(-1), 'up');
    assert.match((await walk({ id: 'x', step: 'push', words: 'a.ts(1,1): error TS2322: bad', cure: 'body' }, { heals: false, back: false })).asks[1]!, /no error gone, and its changes are still in the folder/u);
    const slow = await walk({ id: 'x', step: 'push', words: 'a.ts(1,1): error TS2322: bad' }, { minutes: 31 }), long = await walk({ id: 'x', step: 'push', words: 'a.ts(1,1): error TS2322: bad' }, { turnsEach: 4 });
    assert.deepEqual([r.limit, slow.limit, long.limit, (await walk(NINE[7]!)).limit], ['same', 'minutes', 'turns', undefined]);
    assert.deepEqual([slow.repairs, slow.why.split(' · ')[0], long.repairs, long.why.split(' · ')[0]], [1, 'limit reached: 30 minutes', 1, 'limit reached: 4 body turns']);
  }),
  scene('BODY-WRAP-ONE-GOAL', 'HQ turns the walk on for one named goal: that goal walks, also next to another goal in one batch, and the other one does not', async root => {
    const told = (...goals: string[]) => goals.filter(g => bodyWrapLive(g, wrapLaunchEnv(goals, root))).join(), set = async (key: string, value: string) => {
      const r = await setOpsValue({ key: `body-wrap.yaml#${key}`, value, by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot: root }); assert.ok(r.ok, r.error);
    };
    const seen = [told('A')];
    await set('live', '1'); seen.push(told('A'));
    await set('only_goal', 'A'); seen.push(told('A'), told('B'), told('A', 'B'));
    await set('only_goal', 'A, C'); seen.push(told('A', 'B', 'C'));
    // The name may carry the body it is for; the bodies are sent the names alone, as an older build compares nothing else.
    await set('only_goal', 'A:subagent, C'); seen.push(told('A', 'B', 'C')); assert.equal(wrapLaunchEnv(['A'], root).ELANOUS_CAPSULE_BODY_WRAP, 'A,C');
    await set('only_goal', 'all'); seen.push(told('B'));
    await set('live', '0'); seen.push(told('A'));
    assert.deepEqual(seen, ['', '', 'A', '', 'A', 'A,C', 'A,C', 'B', '']);
    assert.equal(bodyWrapLive('', { ELANOUS_CAPSULE_BODY_WRAP: '' }), false);
  }),
  scene('BODY-WRAP-NAMED-NO-MISSION', 'The conductor sends the named goals to a child harness that walks, although every host has a mission door; the others stay missions, and «all» moves none', async root => {
    const place = (name: string, only: string, hosts = 4, light = false) => placeNamed(root, name, only, { hosts, light, share: light ? 1 : 0 });
   const got = [await place('two', 'A,C'), await place('gone', 'Z'), await place('every', 'all'), await place('last', 'D', 1), await place('light', 'B', 4, true)];
    assert.deepEqual(got,
      [{ walks: 'A,C', missions: 2 }, { walks: '', missions: 4 }, { walks: '', missions: 4 }, { walks: 'D', missions: 0 }, { walks: 'B', missions: 0, subagents: 'A,C,D' }], JSON.stringify(got));
  }),
  scene('BODY-WRAP-NAMES-THE-BODY', 'A goal named with «:subagent» goes to a subagent that walks although its share is 0; a named security class, or a ceiling that allows no writing subagent, keeps it on a child harness that walks', async root => {
    const got = [await placeNamed(root, 'asked', 'A:subagent,C'), await placeNamed(root, 'secret', 'A:subagent', { security: 'A' }), await placeNamed(root, 'ceiling', 'A:subagent', { ceiling: '1' }), await placeNamed(root, 'off', 'A:subagent', { live: '0' }),
      // A large goal is drawn by its size only when nobody asked. One host of four takes subagents, and it is the last: A waits for it, and each host before it, with room for one goal, takes the goal behind A.
      await placeNamed(root, 'large', 'A:subagent', { tags: ['verb:make', 'size:large'] }), await placeNamed(root, 'one-host', 'A:subagent', { lightHosts: 1 }), await placeNamed(root, 'no-host', 'A:subagent', { lightHosts: 0 })];
    assert.deepEqual(got, [{ subagents: 'A', walks: 'C', missions: 2 }, { subagents: '', walks: 'A', missions: 3 }, { subagents: '', walks: 'A', missions: 3 }, { subagents: '', walks: '', missions: 4 },
      { subagents: 'A', walks: '', missions: 3 }, { subagents: 'A', walks: '', missions: 3 }, { subagents: '', walks: '', missions: 3, waits: 'body-environment' }], JSON.stringify(got));
  }),
  scene('GRAPH-CANARY-GOES-ON', 'With «next» the conductor names goals by itself, as many at once as the operating value says: the first in rank goes to a subagent that walks. A named goal comes first, one that runs keeps the turn, and a goal without a seat gives it to the next', async root => {
    const hour = 3_600_000, ago = (h: number) => new Date(Date.parse('2026-12-23T00:00:00.000Z') - h * hour).toISOString();
    const got = [await placeNamed(root, 'next', 'next'), await placeNamed(root, 'gone', 'Z:subagent,next'), await placeNamed(root, 'named', 'C:subagent,next'), await placeNamed(root, 'runs', 'next', { rows: { A: { status: 'placed', walks: true } } }),
      await placeNamed(root, 'ran', 'next', { rows: { A: { status: 'done', walks: true } } }), await placeNamed(root, 'kept', 'next', { rows: { B: { walkAsked: ago(0.2) } } }), await placeNamed(root, 'no-seat', 'next', { rows: { A: { walkAsked: ago(1) } } }),
      await placeNamed(root, 'again', 'next', { rows: { A: { walkAsked: ago(4) } } }), await placeNamed(root, 'tried', 'next', { rows: { A: { attempts: 1 } } }), await placeNamed(root, 'secret', 'next', { security: 'A' }), await placeNamed(root, 'off', 'next', { live: '0' }),
      await placeNamed(root, 'three', 'next', { atOnce: '3' }), await placeNamed(root, 'two-left', 'next', { atOnce: '3', rows: { A: { status: 'placed', walks: true } } }),
      // A waits for another goal (now, and an hour ago), then A found no seat in one round and in two.
      ...await Promise.all([0.1, 1].map(h => placeNamed(root, `behind-${h}`, 'next', { rows: { A: { wait: { since: ago(9), at: ago(h), code: 'same-failure', why: 'sim' } } } }))),
      ...await Promise.all([0, 1].map(n => placeNamed(root, `missed-${n}`, 'next', { rows: { A: { walkAsked: ago(0.2), walkMissed: n } } })))];
    assert.deepEqual(got.map(g => [g.subagents, g.walks, g.missions]), [['A', '', 3], ['A', '', 3], ['C', '', 3], ['', '', 3], ['B', '', 2], ['B', '', 3], ['B', '', 3], ['A', '', 3], ['B', '', 3], ['B', '', 3], ['', '', 4], ['A,B,C', '', 1], ['B,C', '', 1], ['B', '', 3], ['A', '', 3], ['A', '', 3], ['B', '', 3]], JSON.stringify(got));
  }),
  scene('BODY-WRAP-FOLDER-BACK', 'An undone repair leaves the files as they were, unfinished ones too, and keeps what it wrote under a ref', async root => {
    const dir = join(root, 'folder'), put = (f: string, text: string) => writeFileSync(join(dir, f), text), read = (f: string) => existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null;
    const git = (args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    mkdirSync(dir, { recursive: true }); git(['init', '-q', '-b', 'work']); put('a', 'base'); put('.gitignore', 'dep\n'); git(['add', '.']); git(['commit', '-qm', 'base']);
    put('a', 'mine, not committed'); put('new', 'mine, not tracked'); put('dep', 'installed');
    const status = git(['status', '--porcelain']), mark = markFolder(git);
    assert.equal(git(['status', '--porcelain']), status);
    // Only edits and a new file, no commit: the head alone would say nothing happened.
    put('a', 'repair'); put('extra', 'repair'); rmSync(join(dir, 'new'));
    assert.ok(restoreFolder(git, mark, 'refs/body-wrap/x/1'));
    assert.deepEqual([read('a'), read('new'), read('extra'), read('dep'), git(['status', '--porcelain'])], ['mine, not committed', 'mine, not tracked', null, 'installed', status]);
    assert.equal(git(['show', 'refs/body-wrap/x/1:extra']), 'repair');
    put('a', 'repair 2'); git(['commit', '-qam', 'repair 2']); put('extra', 'repair 2');
    assert.ok(restoreFolder(git, mark, 'refs/body-wrap/x/2'));
    assert.deepEqual([read('a'), read('extra'), git(['rev-parse', 'HEAD']).trim(), git(['status', '--porcelain'])], ['mine, not committed', null, mark.head, status]);
    assert.ok(restoreFolder(git, mark, 'refs/body-wrap/x/3'));
    assert.throws(() => git(['rev-parse', '--verify', '-q', 'refs/body-wrap/x/3']));
  }),
  scene('BODY-WRAP-TWO-STOPS', 'A folder repair before the work and a type repair after it both fit in one goal, each at its own step', async () => {
    const r = await walk([{ id: 'a', step: 'prepare', words: 'error: could not lock config file .git/config: File exists', cure: 'prepare' }, { id: 'b', step: 'push', words: 'a.ts(1,1): error TS2322: bad', cure: 'body' }]);
    assert.deepEqual([r.ok, r.repaired, r.rows.filter(x => x.step === 'work').length], [true, ['folder:prepare', 'type-error:body'], 1], r.why);
  }),
];
