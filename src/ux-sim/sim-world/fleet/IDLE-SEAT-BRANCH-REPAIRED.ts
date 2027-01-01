// IDLE-SEAT-BRANCH-REPAIRED — 12-24 12:20: 336 repairs waited on pull requests of seats. Only a server with a GitHub login could take one, there was one
// such server, and nobody had moved 319 of the 336 branches for six hours or more.
// Real: the round, the reading and seeding of the pull request, HQ's push, git. Synthetic: the list of pull requests, the clock and the body's commit.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { branchWorkReader, changedText, headTimesReader, pushedText } from '../../../kit/fleet-conductor/idle-branch.js';
import { liveShipToHq, nodeHarvest, runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { git, world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

type Goals = Record<string, Record<string, unknown>>;
/** One round `hours` after the branches were last moved. The production list has no login on any server. */
async function round(root: string, prs: Parameters<typeof world>[1], hours: number, o: { hosts?: number; execution?: boolean; change?: (goals: Goals) => void; ports?: Partial<ConductorPorts>; policy?: object } = {}) {
  const w = await world(root, prs, undefined, 0), read: number[] = [], told: string[] = [], path = join(w.d().dir, 'ledger.json'), now = new Date(Date.now() + hours * 3_600_000);
  const l = JSON.parse(readFileSync(path, 'utf8')) as { goals: Goals }; o.change?.(l.goals); writeFileSync(path, JSON.stringify(l));
  const work = branchWorkReader(join(root, 'state'), join(root, 'hq'), 10_000);
  const d = () => { const x = w.d(), facts = x.ports.repairFacts!; return { ...x, now, policy: { ...x.policy, foreignPr: { ...x.policy.foreignPr, ...o.policy } }, deferLaunch: false, ports: { ...x.ports, headTimes: headTimesReader(join(root, 'hq'), 10_000), branchWork: work,
    prComment: (_n: number, body: string) => { told.push(body); return true; },
    hosts: () => Array.from({ length: o.hosts ?? 1 }, (_, i) => `worker-${i + 1}`), githubLogin: () => false, repairFacts: t => { read.push(t.pr); return facts(t); },
    openPrs: () => Object.keys(prs).map(Number).map(n => { const v = x.ports.prView(n)!; return { number: n, state: v.state, isDraft: true, headRefOid: v.head, headRefName: v.branch, baseRefName: v.base, title: v.title, body: '',
      labels: (v.labels ?? []).map(name => ({ name })), isCrossRepository: false, files: [] }; }) as never, ...o.ports } satisfies ConductorPorts }; };
  if (o.execution) await runConductorNode('execution', d());
  await runConductorNode('place', d());
  const log = () => readFileSync(join(d().dir, 'events.jsonl'), 'utf8');
  return { w, d, told, read, log, sent: w.launches.map(x => x.goals[0]!.id), harvest: async () => { nodeHarvest(d()); await nodeShipRound(d()); } };
}
const commit = (dir: string): void => { writeFileSync(join(dir, 'src/part.py'), 'repaired\n'); execFileSync('git', ['-C', dir, 'add', '-A']); git(dir, ['commit', '-qm', 'repair']); };

/** The body merged main in and settled a conflict inside that merge. The note names the settled file, and not the file that only came with main. */
function settledInAMerge(dir: string): void {
  const put = (file: string, text: string, message: string): string => { writeFileSync(join(dir, file), text); git(dir, ['add', '-A']); git(dir, ['commit', '-qm', message]); return git(dir, ['rev-parse', 'HEAD']).trim(); };
  mkdirSync(dir, { recursive: true }); git(dir, ['init', '-q', '-b', 'main']); git(dir, ['config', 'user.name', 'scene']); git(dir, ['config', 'user.email', 'scene@example.invalid']); put('both.txt', 'start\n', 'start');
  git(dir, ['checkout', '-qb', 'seat']); const from = put('both.txt', 'seat\n', 'seat'); git(dir, ['checkout', '-q', 'main']); put('both.txt', 'main\n', 'main'); put('only-main.txt', 'x\n', 'more'); git(dir, ['checkout', '-q', 'seat']);
  const run = (args: string[]) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' }); assert.equal(run(['merge', '-q', 'main']).status, 1);
  const to = put('both.txt', 'both\n', 'merge main'); assert.equal(pushedText(run, from, to), 'main merged in; changed `both.txt`');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IDLE-SEAT-BRANCH-REPAIRED',
  title: 'A red pull request of a seat that nobody moves any more is repaired by a small body on any server; one that its owner moves is left alone',
  async run({ universeRoot }) {
    const at = (name: string) => join(universeRoot, name), ID = 'LAND-REPAIR-1', seat = { branch: 'UX/one', title: '[UX] a part' };
    // At the promised six-hour threshold an eligible branch already starts repair.
    const six = await round(at('six-hours'), { 1: seat }, 6);
    assert.deepEqual([six.sent, six.w.launches[0]?.kind], [[ID], 'subagent'], `six hours: expected a repair subagent, observed ${JSON.stringify([six.sent, six.w.launches[0]?.kind])}; ${six.log().slice(-1500)}`);

    // Nobody has moved it for seven hours: a small body repairs it, HQ pushes on top of the head it read, and the owner reads what came and how to go back.
    const a = await round(at('idle'), { 1: seat }, 7), before = a.w.tip('UX/one');
    assert.deepEqual([a.sent, a.w.launches[0]?.kind], [[ID], 'subagent'], a.log().slice(-1500));
    a.w.answer(a.w.launches[0]!, commit); await a.harvest();
    const after = a.w.tip('UX/one');
    assert.notEqual(after, before, a.log().slice(-1500));
    assert.equal(git(join(universeRoot, 'idle', 'host'), ['merge-base', before, after]).trim(), before);
    assert.equal(a.told.length, 1);
    assert.ok([before, after, ': changed `src/part.py`\n'].every(x => a.told[0]!.includes(x)), a.told[0]);   // the file, not the first line of a commit
    assert.equal(changedText('src/a.ts\n\nsrc/a.ts\nsrc/@x`y\n', true), 'main merged in; changed `src/a.ts`, 1 more');
    assert.match(changedText(null, false), /could not be read/u);
    assert.match(changedText('src/a.ts\n', null), /^whether main was merged in could not be read; changed/u);
    assert.match(a.log(), /"kind":"idle-branch-repaired"/u);
    // A later harvest must not ship the same repair or notify the owner a second time.
    await a.harvest();
    assert.deepEqual([a.w.tip('UX/one'), a.told.length], [after, 1], a.log().slice(-1500));
    settledInAMerge(at('settled'));

    // Its owner moved it an hour ago: nothing starts, nothing is read, and it does not turn into a job for a heavier body. Six hours later it starts.
    const b = await round(at('busy'), { 1: seat }, 1);
    assert.deepEqual([b.sent, b.read, b.w.row(ID).isolationLevel], [[], [], undefined], b.log().slice(-1500));
    const busy = b.d(); await runConductorNode('place', { ...busy, now: new Date(+busy.now + 6 * 3_600_000) });
    assert.deepEqual(b.w.launches.map(x => x.goals[0]!.id), [ID], b.log().slice(-1500));

    // The owner comes back while the body works, or in the very moment of the push: his commit stays, and nothing is written over it.
    const c = await round(at('back'), { 1: seat }, 7);
    c.w.push('UX/one', 'src/part.py', 'the owner went on\n'); const his = c.w.tip('UX/one');
    c.w.answer(c.w.launches[0]!, commit); await c.harvest();
    assert.deepEqual([c.w.tip('UX/one'), c.told], [his, []], c.log().slice(-1500));
    const m = await round(at('moment'), { 1: seat }, 7);
    m.w.answer(m.w.launches[0]!, commit); const raced = m.w.race('UX/one', 'src/part.py', 'the owner was faster\n'); await m.harvest();
    assert.deepEqual([m.w.tip('UX/one'), m.told], [raced, []], m.log().slice(-1500));
    // Somebody holds it while the body works: the repair stays at HQ.
    let hold: string | null = null;
    const h = await round(at('held-late'), { 1: seat }, 7, { ports: { landHold: () => hold } }), kept = h.w.tip('UX/one');
    hold = 'landing hold'; h.w.answer(h.w.launches[0]!, commit); await h.harvest();
    assert.deepEqual([h.w.tip('UX/one'), h.told], [kept, []], h.log().slice(-1500));

    // A mission begins on the branch while the body works: HQ asks again right before the push.
    const mission = (root: string, row: object) => { mkdirSync(join(root, 'state', 'agent-missions'), { recursive: true }); writeFileSync(join(root, 'state', 'agent-missions', 'one.json'), JSON.stringify(row)); };
    const late = await round(at('mission-late'), { 1: seat }, 7), still = late.w.tip('UX/one');
    mission(at('mission-late'), { status: 'running', workerPid: process.pid, pushScope: { branch: 'UX/one' } });
    late.w.answer(late.w.launches[0]!, commit); await late.harvest();
    assert.deepEqual([late.w.tip('UX/one'), late.told], [still, []], late.log().slice(-1500));
    // The repair itself introduces a change to a security, money, or other person-kept file: HQ does not push.
    const strayGate = (dir: string): void => {
      mkdirSync(join(dir, 'src/land-graph'), { recursive: true });
      writeFileSync(join(dir, 'src/land-graph/part.py'), 'changed\n');
      execFileSync('git', ['-C', dir, 'add', '-A']);
      git(dir, ['commit', '-qm', 'repair']);
    };
    const strays: readonly [string, string | ((dir: string) => void)][] = [
      ['stray-security', 'src/auth/session.py'],
      ['stray-money', 'src/billing/charge.py'],
      ['stray-gate', strayGate],
    ];
    for (const [name, change] of strays) {
      const x = await round(at(name), { 1: seat }, 7), kept = x.w.tip('UX/one');
      x.w.answer(x.w.launches[0]!, change); await x.harvest();
      assert.deepEqual([name, x.w.tip('UX/one'), x.told], [name, kept, []], x.log().slice(-1500));
    }
    // GitHub does not take the comment: the next round says it, once.
    let down = true; const said: string[] = [];
    const quiet = await round(at('untold'), { 1: seat }, 7, { ports: { prComment: (_n, body) => { if (down) return false; said.push(body); return true; } } });
    quiet.w.answer(quiet.w.launches[0]!, commit); await quiet.harvest(); assert.deepEqual(said, []);
    down = false; await runConductorNode('place', quiet.d()); await runConductorNode('place', quiet.d());
    assert.equal(said.length, 1, quiet.log().slice(-1500));
    // A day later the text is old news: it is dropped and written down, and GitHub is not asked.
    let asked = 0;
    const old24 = await round(at('untold-late'), { 1: seat }, 7, { ports: { prComment: () => { asked++; return false; } } });
    old24.w.answer(old24.w.launches[0]!, commit); await old24.harvest(); const tried = asked, day = old24.d();
    await runConductorNode('place', { ...day, now: new Date(+day.now + 25 * 3_600_000) });
    assert.deepEqual([asked - tried, /"idle-owner-never-told"/u.test(old24.log())], [0, true], old24.log().slice(-1500));
    // A commit made seven hours ago is pushed now: the branch moved now, though its commit is old.
    let first: string | null = 'landing hold';
    const old_ = await round(at('old-commit'), { 1: seat }, 7, { ports: { landHold: () => first } });
    first = null; old_.w.push('UX/one', 'src/part.py', 'made long ago\n'); git(join(universeRoot, 'old-commit', 'hq'), ['fetch', '-q', 'origin']);
    await runConductorNode('place', old_.d()); assert.equal(old_.w.launches.length, 0, old_.log().slice(-1500));
    const later = old_.d(); await runConductorNode('place', { ...later, now: new Date(+later.now + 7 * 3_600_000) });
    assert.equal(old_.w.launches.length, 1, old_.log().slice(-1500));

    // Never, however long it stands still: each for its own reason.
    mission(at('mission'), { status: 'running', workerPid: process.pid, pushScope: { branch: 'UX/one' } });
    mission(at('ended'), { status: 'completed', workerPid: process.pid, pushScope: { branch: 'UX/one' } });
    const never: Record<string, [Parameters<typeof world>[1][number], Parameters<typeof round>[3]?]> = {
      hold: [seat, { ports: { landHold: () => 'landing hold' } }],
      label: [{ ...seat, labels: ['elanous:do-not-land'] }],
      lane: [seat, { ports: { hqLaneText: () => '1|UX/one waits\n' } }],
      'no-lane': [seat, { ports: { hqLaneText: () => null } }],
      mission: [seat],
      folder: [seat, { change: () => {   // a folder of HQ has a commit of last month that nobody pushed
        const hq = join(universeRoot, 'folder', 'hq'), when = `${Math.floor(Date.now() / 1000) - 30 * 86_400} +0000`, env = { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x', GIT_COMMITTER_DATE: when };
        const own = execFileSync('git', ['-C', hq, 'commit-tree', '-m', 'not pushed', 'HEAD^{tree}'], { env, encoding: 'utf8' }).trim(); git(hq, ['branch', '-f', 'UX/one', own]);
      } }],
      unknown: [seat, { ports: { headTimes: () => new Map() } }],
      off: [seat, { policy: { idlePushH: 0 } }],
      named: [seat, { policy: { keepPrs: [1] } }],
      person: [{ ...seat, title: '[UX] a page for a customer' }],
      release: [{ ...seat, branch: 'release/one' }],
      security: [{ ...seat, file: 'src/auth/session.py' }],
      money: [{ ...seat, file: 'src/kit/billing/sum.py' }],
      deletion: [{ ...seat, file: 'src/kit/cleanup/old.py' }],
      input: [{ ...seat, file: 'src/rtcu/click.py' }],
      gate: [{ ...seat, file: 'src/land-graph/part.py' }],
    };
    for (const [name, [pr, o]] of Object.entries(never)) {
      const x = await round(at(name), { 1: pr }, 99, o);
      assert.deepEqual([name, x.sent], [name, []], x.log().slice(-1500));
    }
    // The fleet's own branch of such a named pull request is repaired as ever.
    assert.deepEqual((await round(at('named-own'), { 1: { branch: 'fleet/one' } }, 7, { policy: { keepPrs: [1] } })).sent, [ID]);
    // What HQ cannot read is said, once a day, and while it can be read nothing is said.
    const blind = await round(at('blind'), { 1: seat }, 99, { ports: { branchWork: () => { throw Error('the folder is gone'); } } }); await runConductorNode('place', blind.d());
    assert.deepEqual([blind.sent, blind.log().split('"kind":"idle-rules-unread"').length - 1], [[], 1], blind.log().slice(-1500));
    assert.match(blind.log(), /the work on the branches: Error: the folder is gone/u);
    assert.doesNotMatch(a.log(), /idle-rules-unread/u);
    assert.deepEqual((await round(at('ended'), { 1: seat }, 99)).sent, [ID]);
    // The fleet's own branch may change what a seat's may not: that rule is as before.
    assert.deepEqual((await round(at('own'), { 1: { branch: 'fleet/one', file: 'src/land-graph/part.py' } }, 7)).sent, [ID]);
    // A server with a login takes the security one as before: with a pull request of its own, never on the seat's branch.
    const door = await round(at('door'), { 1: { ...seat, file: 'src/auth/session.py' } }, 99, { ports: { githubLogin: () => true } });
    assert.ok(Object.values(door.w.batches()).every(x => !(x as { repairTarget?: unknown }).repairTarget), door.log().slice(-1500));
    // A logged-in server with a native mission door can take guarded work, but not target the seat branch.
    for (const [name, file] of [['security', 'src/auth/session.py'], ['money', 'src/kit/billing/sum.py']] as const) {
      let launched = '', answer = '', created = 0;
      let policy!: Parameters<typeof liveShipToHq>[1];
      const x = await round(at(`door-native-${name}`), { 1: { ...seat, file } }, 99, { execution: true, ports: {
        githubLogin: () => true, missionAvailable: () => ({ door: 'native', why: 'sim' }),
        launchMission: (_host, batch) => { launched = batch; return { ok: true, id: 'sim' }; },
        shipToHq: input => liveShipToHq(input, policy, join(universeRoot, `door-native-${name}`, 'hq'), ((args: string[]) => {
          if (args[1] === 'create') created++;
          return { ok: true, stdout: Buffer.from(args[1] === 'create' ? 'https://github.example/o/r/pull/2\n' : '[]'), stderr: Buffer.from('') };
        }) as never),
        readMission: () => answer ? { status: 'done', id: 'sim', summary: 'Repaired. CHILD_RESULT LAND-REPAIR-1 pr=none', untyped: answer } : { status: 'running', id: 'sim' },
      } });
      policy = x.w.policy;
      const kept = x.w.tip('UX/one');
      assert.ok(launched, `expected a launched mission for ${name}, observed none: ${x.log().slice(-1500)}`);
      const batch = x.w.batches().find(b => b.id === launched);
      assert.ok(batch, `expected launched batch ${launched} for ${name}, observed none`);
      assert.equal(batch.repairTarget, undefined, `expected no repairTarget for ${name}, observed ${JSON.stringify(batch.repairTarget)}`);
      const host = join(universeRoot, `door-native-${name}`, 'host');
      git(host, ['fetch', '-q', 'origin', 'UX/one']); git(host, ['checkout', '-q', '--detach', 'FETCH_HEAD']);
      commit(host); answer = git(host, ['rev-parse', 'HEAD']).trim();
      git(host, ['update-ref', `refs/heads/capsule-left/${answer}`, answer]);
      await x.harvest();
      assert.equal(created, 1, `expected one proposal PR for ${name}, observed ${created}: ${x.log().slice(-1500)}`);
      assert.equal(x.w.tip('UX/one'), kept, `expected ${name} seat tip ${kept}, observed ${x.w.tip('UX/one')}`);
    }

    // A row that an older build gave to the heavier body without saying why is asked once more; one whose reason stays is not.
    const old = (more: object) => ({ change: (g: Goals) => { Object.assign(g[ID]!, { isolationLevel: 'L3', ...more }); } });
    assert.deepEqual((await round(at('old'), { 1: { branch: 'fleet/one' } }, 7, old({}))).sent, [ID]);
    assert.deepEqual((await round(at('stays'), { 1: { branch: 'fleet/one', file: 'src/auth/session.py' } }, 7, old({ notLight: "security, money or a customer's PC: src/auth/session.py" }))).sent, []);

    // One whose hold names guarded work goes to a small body once the hold ends.
    let on: string | null = 'landing hold: money, the owner reads it first';
    const free = await round(at('freed'), { 1: { branch: 'fleet/one' } }, 7, { ports: { landHold: () => on } });
    assert.deepEqual(free.sent, []);
    on = null; await runConductorNode('place', free.d());
    assert.deepEqual(free.w.launches.map(x => x.goals[0]!.id), [ID], free.log().slice(-1500));
    return { ok: true };
  },
}];
