// SYSTEM-LANDING-TAKES-ITSELF-BACK: a pull request the system landed without a hand, and that made a test of main red, is repaired or taken back
// without a hand. DIRECTOR 12-23: only what the system landed; only when the red is proven to be that PR's; a repair goal first and 20 minutes for
// it; then an ordinary pull request that reverts it; never on a conflict or a protected path; more than two in twenty stops the system's share.
// Real: the tick, its book on disk, the choice, the revert (git worktree, revert, push) between git repositories.
// Synthetic: the desk's answers, the clock, the repair goal's progress, GitHub's «create» and the operator's mail.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { landedRedTick, revertBranch, type LandedRedPorts, type Landing } from '../../../land-graph/train/landed-red.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLICY = { windowH: 12, candidatesMax: 5, repairWaitMin: 20, revertMax: 2, revertOf: 20 };
const redOf = (pr: number) => `src/a/part.test.ts > part ${pr} adds`, RED = redOf(900);
type Answer = { host: string; failures: string[] } | 'unmeasured';

function world(root: string, o: { answers?: (pr: number, round: number) => Answer; files?: string[]; conflict?: boolean; hand?: boolean; count?: number; repairGreenAt?: number; greenAgainAt?: number; pushFails?: number } = {}) {
  const at = (d: string) => join(root, d), origin = at('origin.git'), hq = at('hq'), seed = at('seed');
  const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  for (const d of [seed, at('state')]) mkdirSync(d, { recursive: true });
  const commit = (file: string, text: string, message: string) => { mkdirSync(join(seed, file, '..'), { recursive: true }); writeFileSync(join(seed, file), text); git(seed, 'add', '-A'); git(seed, 'commit', '-qm', message); return git(seed, 'rev-parse', 'HEAD'); };
  git(root, 'init', '-q', '--bare', '-b', 'main', origin); git(seed, 'init', '-q', '-b', 'main'); commit('src/a/part.ts', 'one\n', 'main');
  const files = o.files ?? ['src/a/part.ts'], landings: Landing[] = [];
  for (let i = 0; i < (o.count ?? 1); i++) {
    const parent = git(seed, 'rev-parse', 'HEAD'), file = i ? `src/a/part-${i}.ts` : files[0]!, merged = commit(file, `broken ${i}\n`, `a part (#${900 + i})`);
    landings.unshift({ pr: 900 + i, head: merged, merged, parent, at: Date.UTC(2026, 11, 23), files: i ? [file] : files });
  }
  if (o.conflict) commit(files[0]!, 'main went on\n', 'main goes on');
  git(seed, 'push', '-q', origin, 'main'); git(root, 'clone', '-q', origin, hq); git(hq, 'config', 'user.name', 'sim'); git(hq, 'config', 'user.email', 'sim@example.invalid'); git(hq, 'config', 'commit.gpgsign', 'false');
  let min = 0, pushes = 0, share = 25, inWindow = true; const checks: string[] = [], repairs: number[] = [], opened: number[] = [], told: string[] = [], shares: string[] = [], resumed: number[] = [], rounds: Record<number, number> = {};
  const ports: LandedRedPorts = {
    now: () => Date.UTC(2026, 11, 23) + min * 60_000, book: at('state/landed-red.json'),
    landings: () => (o.hand || !inWindow) ? [] : landings, // a PR a person landed is not in this list
    reds: () => (o.hand ? [900] : landings.map(l => l.pr)).map(pr => ({ test: redOf(pr), seenOn: git(hq, 'rev-parse', 'origin/main') })),
    check: (l, tests, avoid) => { const n = rounds[l.pr] = (rounds[l.pr] ?? 0) + 1, a = o.answers?.(l.pr, n) ?? { host: `server-${n}`, failures: [redOf(l.pr)] };
      checks.push(`${l.pr} ${tests.join()} not:${avoid.join('+')}`); return a === 'unmeasured' ? { state: 'unmeasured' } : { state: 'done', ...a }; },
    repair: l => { repairs.push(l.pr); return `LAND-REPAIR-${l.pr}`; },
    repairGreen: () => min >= (o.repairGreenAt ?? Infinity),
    stillRed: () => min < (o.greenAgainAt ?? Infinity),
    revert: l => { if (pushes++ < (o.pushFails ?? 0)) return { ok: false, reason: 'no network' }; const r = revertBranch(hq, l); if (r.ok) opened.push(l.pr); return r.ok ? { ok: true, pr: 1000 + l.pr } : r; },
    tell: line => { told.push(line); },
    stopShare: why => { const prev = share; share = 0; shares.push(why); return prev; },
    resumeShare: prev => { share = prev; resumed.push(prev); return true; },
  };
  const minutes = async (n: number) => { for (let i = 0; i < n; i++) { min++; await landedRedTick(ports, POLICY); } };
  return { minutes, checks, repairs, opened, told, shares, resumed, share: () => share, expireWindow: () => { inWindow = false; }, branches: () => git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/fleet').split('\n').filter(Boolean),
    file: (branch: string) => git(origin, 'show', `${branch}:${files[0]}`), ahead: (branch: string) => git(origin, 'rev-list', '--count', `main..${branch}`), clean: () => git(hq, 'worktree', 'list').split('\n').length === 1 && !git(hq, 'status', '--porcelain') };
}

const CASES: Record<string, (root: string) => Promise<unknown>> = {
  // proven on two servers: a repair goal at once, nothing else for 20 minutes, then one ordinary PR that takes it back, once
  'ITS-OWN-RED': async root => { const w = world(root); await w.minutes(3); const early = [w.repairs.join(), w.opened.length, w.checks.length, w.checks[1]!.includes('not:server-1')]; await w.minutes(18); const before = w.opened.length; await w.minutes(20);
    const got = [early, before, w.opened.join(), w.repairs.join(), w.branches().join(), w.file('fleet/revert-900'), w.ahead('fleet/revert-900'), w.shares.length, w.clean()];
    return JSON.stringify(got) === JSON.stringify([['900', 0, 2, true], 0, '900', '900', 'fleet/revert-900', 'one', '1', 0, true]) || got; },
  // the check that compares with the main before the PR finds nothing new: an old red
  'OLD-RED': async root => { const w = world(root, { answers: (_p, n) => ({ host: `server-${n}`, failures: [] }) }); await w.minutes(40); return (w.checks.length === 1 && !w.repairs.length && !w.opened.length) || w; },
  // red on one server and green on the next, the same server twice, no answer at all: none of them proves anything
  'THE-SERVERS-FAULT': async root => {
    const a = world(join(root, 'a'), { answers: (_p, n) => ({ host: `server-${n}`, failures: n === 1 ? [RED] : [] }) }); await a.minutes(40);
    const b = world(join(root, 'b'), { answers: () => ({ host: 'server-1', failures: [RED] }) }); await b.minutes(40);
    const c = world(join(root, 'c'), { answers: () => 'unmeasured' }); await c.minutes(40);
    const got = [a, b, c].map(w => [w.repairs.length, w.opened.length, w.checks.length <= 6]); return JSON.stringify(got) === JSON.stringify([[0, 0, true], [0, 0, true], [0, 0, true]]) || got; },
  // main went on in the same lines: the repair goal stays, nothing is pushed, the operator hears it once
  'CONFLICT': async root => { const w = world(root, { conflict: true }); await w.minutes(60); return (w.repairs.join() === '900' && !w.opened.length && !w.branches().length && w.told.length === 1 && w.clean()) || w; },
  // the repair is green within 20 minutes
  'REPAIRED-FIRST': async root => { const w = world(root, { repairGreenAt: 15 }); await w.minutes(60); return (w.repairs.join() === '900' && !w.opened.length && !w.told.length) || w; },
  // another pull request made main green again within the 20 minutes: nothing is taken back
  'GREEN-AGAIN': async root => { const w = world(root, { greenAgainAt: 12 }); await w.minutes(60); return (w.repairs.join() === '900' && !w.opened.length && !w.told.length) || w; },
  // the push fails twice for want of a network: the third try opens the one pull request
  'PUSH-AGAIN': async root => { const w = world(root, { pushFails: 2 }); await w.minutes(60); return (w.opened.join() === '900' && w.branches().join() === 'fleet/revert-900' && !w.told.length && w.clean()) || w; },
  // a path a person decides about: the repair goal, and one line to the operator instead of the revert
  'PROTECTED-PATH': async root => { const w = world(root, { files: ['src/vault/open.ts'] }); await w.minutes(60); return (w.repairs.join() === '900' && !w.opened.length && w.told.length === 1) || w; },
  'LANDED-BY-HAND': async root => { const w = world(root, { hand: true }); await w.minutes(40); return (!w.checks.length && !w.repairs.length && !w.opened.length) || w; },
  // the third in twenty: taken back too, and the share is stopped once
  'THREE-IN-TWENTY': async root => { const w = world(root, { count: 3 }); await w.minutes(90); return (w.opened.slice().sort().join() === '900,901,902' && w.shares.length === 1 && w.share() === 0 && w.told.length >= 1) || w; },
  // once the reverted landings leave the lookup window, the prior share is safely restored
  'RESUME-AFTER-WINDOW': async root => { const w = world(root, { count: 3 }); await w.minutes(90); const stopped = w.share(); w.expireWindow(); await w.minutes(2); return (stopped === 0 && w.share() === 25 && w.resumed.join() === '25') || { stopped, share: w.share(), resumed: w.resumed }; },
  // the real door: the train manager may stop the share and put back what stood before, to the same end time, and write nothing else
  'DOOR-ONLY-ITS-OWN-STOP': async root => {
    const start = Date.UTC(2026, 11, 23, 12), end = start + 6 * 3_600_000, key = 'land-train.yaml#system_share_pct';
    const set = async (by: string, value: number, h: number, untilMs: number | null = null) => (await setOpsValue({ key, value, by, why: 'sim', untilMs }, { stateRoot: root, now: new Date(start + h * 3_600_000) })).ok;
    const got = [await set('TRAIN-MANAGER', 25, 0), await set('OP', 60, 0, end), await set('TRAIN-MANAGER', 80, 1, end),   // no stop of its own yet
      await set('TRAIN-MANAGER', 0, 1), await set('TRAIN-MANAGER', 100, 2, end), await set('TRAIN-MANAGER', 60, 2), await set('TRAIN-MANAGER', 60, 2, end + 1), await set('TRAIN-MANAGER', 60, 7, end),
      await set('TRAIN-MANAGER', 60, 2, end), await set('TRAIN-MANAGER', 60, 2, end),   // put back once
      await set('OP', 0, 3), await set('TRAIN-MANAGER', 60, 3, end)];   // a person's stop is not its own
    return JSON.stringify(got) === JSON.stringify([false, true, false, true, false, false, false, false, true, false, true, false]) || got; },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, run]) => ({
  id: `SYSTEM-LANDING-BACK-${name}`, title: `A red the system landed is repaired or taken back: ${name}`,
  async run(ctx) { const r = await run(ctx.universeRoot); return r === true ? { ok: true } : simWorldFailure(`SYSTEM-LANDING-BACK-${name}`, JSON.stringify(r, (_k, v) => typeof v === 'function' ? undefined : v)); },
}));
