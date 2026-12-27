// REPAIR-LANE-HANDS-THE-HEAD: a spot without a GitHub login, whose copy of the repository holds an old main only, repairs a pull request.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { inParallel, loadRepairPolicy, repairPlacement, repairPr, type RepairOutcome } from '../../../kit/smart-merge/repair-lane.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { liveRepairHand } from '../../../land-graph/repair-hand.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => {
  const r = gitAt(cwd)(['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args]);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

function world(root: string, prs: number, o: { hosts?: string[]; most?: number; big?: number; command?: boolean } = {}) {
  const at = (d: string) => join(root, d), seed = at('seed'), hosts = o.hosts ?? ['spot1'];
  mkdirSync(seed, { recursive: true });
  const commit = (file: string, text = file) => { writeFileSync(join(seed, file), text); git(seed, 'add', file); git(seed, 'commit', '-qm', file); return git(seed, 'rev-parse', 'HEAD'); };
  git(seed, 'init', '-q', '-b', 'main'); commit('base');
  git(root, 'clone', '-q', '--bare', seed, 'mirror.git'); // the spot was built from the bucket now, and main goes on after that
  const targets = Array.from({ length: prs }, (_, i) => {
    git(seed, 'checkout', '-qb', `topic-${i + 1}`, 'main');
    const noise = Array.from({ length: 4000 }, (_x, k) => Bun.hash(`${i}-${k}`)).join('\n');
    return { pr: i + 1, branch: `topic-${i + 1}`, head: commit(`topic-${i + 1}`, o.big === i + 1 ? noise : 'small') };
  });
  git(seed, 'checkout', '-q', 'main');
  const main = commit('upstream');
  git(root, 'clone', '-q', '--bare', seed, 'origin.git'); git(root, 'clone', '-q', 'origin.git', 'hq');
  for (const h of hosts) { git(root, 'clone', '-q', 'mirror.git', h); git(at(h), 'remote', 'set-url', '--push', 'origin', at('no-login')); }
  // a host also has its own `~/elanous-hq/repo.git`, a cut-off copy that never gets what HQ sends
  if (o.command) for (const h of hosts) git(root, 'clone', '-q', '--bare', '--depth', '1', `file://${at('mirror.git')}`, join(at(`home-${h}`), 'elanous-hq', 'repo.git'));
  // the command a host really runs, in the folder HQ starts it in
  const command = (host: string, args: string[]): RepairOutcome => {
    const home = at(`home-${host}`), state = join(home, 'state'); mkdirSync(state, { recursive: true });
    const r = spawnElanousSync(['--config-dir', state, ...args], { cwd: at(host), stateDir: state, bin: join(import.meta.dir, '../../../../bin/elanous.mjs'), encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, HOME: home, ELANOUS_HOME: join(home, 'app'), ELANOUS_TRACK: 'OP', GH_REPO: 'sim/sim' } });
    const said = String(r.stderr || r.stdout);
    try { return JSON.parse(String(r.stdout).trim().split('\n').at(-1) ?? '') as RepairOutcome; } catch { throw new Error(`the command of ${host} gave no outcome (rc ${r.status}): ${said.slice(-400)}`); }
  };
  const hop = at('hop'); writeFileSync(hop, '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o700 });
  const shipped = loadFleetConductorPolicy();
  const policy = { ...shipped, ship: { ...shipped.ship, gitSsh: hop, repairSeedMaxBytes: o.most ?? shipped.ship.repairSeedMaxBytes } };
  const closed = new Set<number>(), repair = { ...loadRepairPolicy()!, generators: [], fix: [] };
  const run = async (hand: boolean, during?: (pr: number) => void, answer = (r: RepairOutcome, _host: string): RepairOutcome => r) => {
    const pool = repairPlacement(hosts, { capacity: () => 1, dir: 'repo', seat: 'OP',
      ...(hand ? { hand: liveRepairHand({ repo: at('hq'), dir: 'repo', policy, on: () => true, stillOpen: t => !closed.has(t.pr), at }) } : {}),
      run: async argv => {
        const args = argv[6]!.replaceAll("'\\''", "'").split("' '").map(x => x.replace(/'+$/, '')), of = (flag: string) => { const i = args.indexOf(flag); return i < 0 ? undefined : args[i + 1]; };
        const repo = at(argv[5]!), pr = Number(args[3]), main_ = of('--handed');
        const r = o.command ? command(argv[5]!, ['land', ...args.slice(1)]) : repairPr({ repo, pr, branch: of('--branch')!, head: of('--head')!, lockDir: join(repo, 'locks'), ...(main_ ? { handed: main_ } : {}) }, repair,
          { exec: () => ({ ok: false, out: '' }), focused: () => ({ ok: true, why: 'sim' }) });
        during?.(pr);
        return { status: 0, stdout: JSON.stringify(answer(r, argv[5]!)) };
      } });
    return inParallel(targets, pool.parallel, t => pool.repair(t));
  };
  const tip = (n: number) => git(at('origin.git'), 'rev-parse', `topic-${n}`);
  const merged = (n: number) => tip(n) !== targets[n - 1]!.head && git(at('origin.git'), 'rev-parse', `topic-${n}^1`) === targets[n - 1]!.head && git(at('origin.git'), 'rev-parse', `topic-${n}^2`) === main;
  const left = () => hosts.flatMap(h => git(at(h), 'for-each-ref', '--format=%(refname)', 'refs/heads/repair-done').split('\n').filter(Boolean)).length;
  return { at, seed, targets, run, tip, merged, left, closed };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-LANE-HANDS-THE-HEAD', title: 'HQ hands the head to a spot without a GitHub login and pushes the repair it made',
  async run(ctx) {
    const root = (d: string) => { const p = join(ctx.universeRoot, d); mkdirSync(p, { recursive: true }); return p; };
    // as it was: the spot looks for the branch in its own copy
    const old = world(root('old'), 1), [was] = await old.run(false);
    // now: every pull request is merged with the main of GitHub, not with the old main of the spot
    const whole = world(root('whole'), 5, { hosts: ['spot1', 'spot2'] }), rows = await whole.run(true);
    // somebody pushed to the branch while the spot worked
    const moved = world(root('moved'), 1), theirs = { sha: '' };
    const [late] = await moved.run(true, () => { git(moved.seed, 'checkout', '-q', 'topic-1'); git(moved.seed, 'commit', '-q', '--allow-empty', '-m', 'theirs'); git(moved.seed, 'push', '-q', moved.at('origin.git'), 'topic-1'); theirs.sha = git(moved.seed, 'rev-parse', 'HEAD'); });
    // closed while the spot worked
    const shut = world(root('shut'), 1), [gone] = await shut.run(true, () => { shut.closed.add(1); });
    // one pull request is too big to hand over; the others are still repaired by the only spot
    const big = world(root('big'), 3, { most: 20_000, big: 2 }), mixed = await big.run(true);
    // the spot names another commit than the one it left
    const wrong = world(root('wrong'), 1), [lie] = await wrong.run(true, undefined, r => ({ ...r, newHead: 'c'.repeat(40) }));
    // the real command on a host that has another copy of the repository at home
    const placed = world(root('placed'), 1, { command: true }), [there] = await placed.run(true);
    // a host that cannot read a commit: another one is asked, once; two that cannot are a failure, not a branch that moved
    const cannot = (r: RepairOutcome): RepairOutcome => ({ pr: r.pr, head: r.head, result: 'transient', unread: true, why: 'not read on this host' });
    const second = world(root('second'), 2, { hosts: ['spot1', 'spot2'] }), helped = await second.run(true, undefined, (r, h) => h === 'spot1' ? cannot(r) : r);
    const none = world(root('none'), 1, { hosts: ['spot1', 'spot2', 'spot3'] }), asked: string[] = [], [blind] = await none.run(true, undefined, (r, h) => { asked.push(h); return cannot(r); });
    const got = {
      placed: [there?.result, placed.merged(1), placed.left()],
      unread: [helped.map(r => r.result), [1, 2].every(second.merged), blind?.result, asked.length, /moved/.test(blind?.why ?? '')],
      before: [was?.result, /find remote ref/.test(was?.why ?? '')],
      whole: [rows.map(r => r.result), [1, 2, 3, 4, 5].every(whole.merged), rows.every(r => r.why.includes('handed over by HQ')), whole.left()],
      moved: [late?.result, late?.why.includes('the branch moved'), moved.tip(1) === theirs.sha],
      closed: [gone?.result, gone?.why.includes('closed'), shut.tip(1) === shut.targets[0]!.head],
      big: [mixed.map(r => r.result), big.merged(1), big.tip(2) === big.targets[1]!.head, big.merged(3)],
      wrong: [lie?.result, wrong.tip(1) === wrong.targets[0]!.head],
    };
    const want = {
      placed: ['repaired', true, 0], unread: [['repaired', 'repaired'], true, 'failed', 2, false],
      before: ['failed', true], whole: [Array(5).fill('repaired'), true, true, 0], moved: ['transient', true, true], closed: ['transient', true, true],
      big: [['repaired', 'transient', 'repaired'], true, true, true], wrong: ['transient', true],
    };
    ctx.recorder.event('repair.handed', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : simWorldFailure(JSON.stringify({ got, want, why: [...rows, late, gone, ...mixed, lie, there, ...helped, blind].map(r => r?.why) }), 'the repair lane does not hand the head over as it should');
  },
}];
