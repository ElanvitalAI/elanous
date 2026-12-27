// Done-when: A board the conductor cannot read logs the reader's own error (not a bare kind), and a board read never goes through a child CLI's output buffer.
// Done-when: A launch that fails on one hand host («cd: no such file or directory») moves the same batch to the next host in the same tick; every host failing ends as refused with each host's reason.
// Done-when: A placed batch that died before it ran (no process · no result · only an error) releases its host and its goals are placed again.
// Done-when: A host without the fleet checkout gets one on first launch — a worktree of its HQ bare repo, else a clone — and a second launch reuses it on origin/main.
//
// 12-04 07:34Z–08:24Z (FLEET-CONDUCTOR-BOARD-LAUNCH · P0): every tick logged {"kind":"board-unreadable"} — the board CLI's 4 MB JSON
// overflowed spawnSync's 1 MB buffer (ENOBUFS) — and mbp launches died on «cd: /Users/…/fleet-repo: no such file or directory»,
// ending the placement. This scene walks the REAL node bodies (src/kit/fleet-conductor/graph-nodes.ts) with fake ports for the
// board and launch, and runs the REAL checkout script (fleetCheckoutScript) in `sh` against throwaway git repos under a fake
// $HOME. Every expectation is a literal.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, nodeRead, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetCheckoutScript, type FleetConductorPolicy } from '../../../kit/fleet-conductor/index.js';
import { DEFAULT_HQ_REPO_SEGMENTS } from '../../../kit/resource-facts/defaults.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-04T08:30:00.000Z');
const NO_CHECKOUT = 'zsh:cd:1: no such file or directory: /home/hand/fleet-repo';

function ports(over: Partial<ConductorPorts>): ConductorPorts {
  const no = (): never => { throw new Error('not in this scene'); };
  return {
    boards: () => ['0.4.5'], nextBoards: () => [], roster: () => ['SIM-CELL'], throughput: () => ({ lands: null, target: null }), boardList: () => [], boardSet: () => true, brain: async () => null, hosts: () => [], accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => ({ ok: true, detail: 'launched' }), readBatch: () => null, pregateStart: no, pregatePoll: () => null, prView: () => null,
    prReady: () => false, mail: () => false, ...over,
  };
}
const events = (dir: string): Array<Record<string, unknown>> =>
  existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as Record<string, unknown>) : [];

export interface BoardLaunchSceneResult {
  readonly unreadable: { outcome: string; event: Record<string, unknown> | null; thrownEvent: Record<string, unknown> | null };
  readonly place: { outcome: string; host: unknown; tried: string[]; events: Array<[unknown, unknown, unknown]>; triedHosts: string[] };
  readonly allFail: { outcome: string; why: string };
  readonly died: { batch: string; goals: string[]; triedHosts: string[]; event: unknown };
  readonly checkout: { worktree: { rc: number | null; head: string; isWorktree: boolean }; clone: { rc: number | null; head: string }; again: { rc: number | null; head: string }; main: string; stderr: string };
}

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@x', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@x' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Runs the board-read, placement and checkout checks under `root` and returns what happened. */
export async function runBoardLaunchScene(root: string): Promise<BoardLaunchSceneResult> {
  const policy = loadFleetConductorPolicy();
  // ── board read: the reader's error is logged as is (returned · thrown) ──
  const d1: ConductorDeps = { now: NOW, dir: join(root, 'read'), runId: 'run-read', policy, ports: ports({ hosts: () => ['hand-a'], boardList: () => ({ error: 'spawnSync eln ENOBUFS' }) }) };
  const r1 = await nodeRead(d1);
  const d1b: ConductorDeps = { now: NOW, dir: join(root, 'read-throw'), runId: 'run-read-throw', policy, ports: ports({ hosts: () => ['hand-a'], boardList: async () => { throw new Error('checklist store locked'); } }) };
  await nodeRead(d1b);
  const unreadable = { outcome: r1.outcome, event: events(d1.dir).find(e => e.kind === 'board-unreadable') ?? null, thrownEvent: events(d1b.dir).find(e => e.kind === 'board-unreadable') ?? null };

  // ── place: mbp has no checkout → the same batch goes to the next host this tick ──
  const seed = (dir: string): void => {
    mkdirSync(dir, { recursive: true });
    const goal = (id: string) => ({ id, version: '0.4.5', kind: 'sim-scene', world: 'ops', priority: 'P0', title: id, done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: NOW.toISOString(), goal: `g ${id}`, triedHosts: [] });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { 'OP-A': goal('OP-A'), 'OP-B': goal('OP-B') }, batches: {}, pregates: {} }));
  };
  const tried: string[] = [];
  const d2: ConductorDeps = { now: NOW, dir: join(root, 'place'), runId: 'run-place', policy, ports: ports({
    hosts: () => ['hand-a', 'hand-b', 'hand-c'],
    launch: (host: string, _b: string, _g: readonly BatchGoalRow[]) => { tried.push(host); return host === 'hand-a' ? { ok: false, detail: NO_CHECKOUT } : { ok: true, detail: 'launched' }; },
  }) };
  seed(d2.dir);
  const r2 = nodePlace(d2);
  const l2 = readLedger(d2);
  const place = { outcome: r2.outcome, host: r2.host, tried, events: events(d2.dir).map(e => [e.kind, e.host, e.next ?? null] as [unknown, unknown, unknown]), triedHosts: l2.goals['OP-A']?.triedHosts ?? [] };

  const d3: ConductorDeps = { now: NOW, dir: join(root, 'place-all'), runId: 'run-all', policy, ports: ports({
    hosts: () => ['hand-a', 'hand-b'], launch: (host: string) => ({ ok: false, detail: host === 'hand-a' ? NO_CHECKOUT : 'ssh: connect to host hand-b port 22: Connection timed out' }),
  }) };
  seed(d3.dir);
  const r3 = nodePlace(d3);
  const allFail = { outcome: r3.outcome, why: String(r3.why ?? '') };

  // ── harvest: a batch that died on launch («setsid: command not found») releases the host; its goals go back to verified ──
  const d4: ConductorDeps = { now: NOW, dir: join(root, 'died'), runId: 'run-died', policy, ports: ports({
    readBatch: () => ({ died: 'zsh:1: command not found: setsid' }),
  }) };
  seed(d4.dir);
  const l4 = readLedger(d4);
  l4.batches['fc-x'] = { id: 'fc-x', host: 'hand-a', goals: ['OP-A', 'OP-B'], at: NOW.toISOString(), state: 'placed', account: null };
  for (const id of ['OP-A', 'OP-B']) Object.assign(l4.goals[id]!, { status: 'placed', batch: 'fc-x', host: 'hand-a' });
  writeFileSync(join(d4.dir, 'ledger.json'), JSON.stringify(l4));
  nodeHarvest(d4);
  const after = readLedger(d4);
  const died = { batch: after.batches['fc-x']?.state ?? '', goals: ['OP-A', 'OP-B'].map(id => after.goals[id]?.status ?? ''), triedHosts: after.goals['OP-A']?.triedHosts ?? [],
    event: events(d4.dir).find(e => e.kind === 'batch-died')?.detail ?? null };

  // ── checkout: the real script in sh, under fake homes ──
  const origin = join(root, 'github.git');
  const work = join(root, 'seed');
  mkdirSync(work, { recursive: true });
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'init', '-q', '-b', 'main', work);
  writeFileSync(join(work, 'README'), 'fleet\n');
  git(work, 'add', 'README'); git(work, 'commit', '-q', '-m', 'seed'); git(work, 'push', '-q', origin, 'main');
  const main = git(work, 'rev-parse', 'HEAD');
  const p: FleetConductorPolicy = { ...policy, placement: { ...policy.placement, repoUrl: `file://${origin}` } };
  const run = (home: string) => {
    const r = spawnSync('sh', ['-c', `${fleetCheckoutScript(p)}\ngit rev-parse HEAD`], { encoding: 'utf8', env: { ...process.env, HOME: home }, cwd: root });
    return { rc: r.status, head: String(r.stdout).trim().split('\n').at(-1) ?? '', stderr: String(r.stderr) };
  };
  // a host with its HQ bare repo (the `eln hq seat` kit layout) → a worktree of it
  const homeA = join(root, 'home-a');
  const hqRepo = join(homeA, ...DEFAULT_HQ_REPO_SEGMENTS);
  mkdirSync(join(hqRepo, '..'), { recursive: true });
  git(root, 'clone', '-q', '--bare', origin, hqRepo);
  const wt = run(homeA);
  const isWorktree = existsSync(join(homeA, 'fleet-repo', '.git')) && !existsSync(join(homeA, 'fleet-repo', '.git', 'HEAD'));
  // a host with nothing → a clone of repo_url
  const homeB = join(root, 'home-b');
  mkdirSync(homeB, { recursive: true });
  const cl = run(homeB);
  // main moves → the next launch reuses the checkout and lands on the new origin/main
  writeFileSync(join(work, 'README'), 'fleet 2\n');
  git(work, 'commit', '-qam', 'two'); git(work, 'push', '-q', origin, 'main');
  const main2 = git(work, 'rev-parse', 'HEAD');
  const again = run(homeA);
  return { unreadable, place, allFail, died, checkout: { worktree: { rc: wt.rc, head: wt.head, isWorktree }, clone: { rc: cl.rc, head: cl.head }, again: { rc: again.rc, head: again.head === main2 ? 'main2' : again.head }, main, stderr: `${wt.stderr}${cl.stderr}${again.stderr}`.slice(0, 400) } };
}

const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CONDUCTOR-BOARD-LAUNCH',
  title: 'The fleet conductor logs why a board is unreadable, moves a failed launch to the next host, and makes a missing host checkout',
  async run(ctx) {
    ctx.recorder.step('board-launch');
    const r = await runBoardLaunchScene(ctx.universeRoot);
    const checks = [
      { ok: r.unreadable.outcome === 'error' && eq(r.unreadable.event?.errors, { '0.4.5': 'spawnSync eln ENOBUFS' }), reason: 'an unreadable board did not log the reader error' },
      { ok: eq(r.unreadable.thrownEvent?.errors, { '0.4.5': 'checklist store locked' }), reason: 'a reader that throws did not log its message' },
      { ok: r.place.outcome === 'placed' && r.place.host === 'hand-b' && eq(r.place.tried, ['hand-a', 'hand-b']), reason: 'a launch failure on the first host did not move the batch to the next host in the same tick' },
      { ok: eq(r.place.events, [['launch-failed', 'hand-a', 'hand-b'], ['placed', 'hand-b', null], ['place-tick', null, null]]), reason: 'the launch failure event did not name the next host' },  // place-tick = the one per-tick summary (FLEET-HOLD-SCOPED-RAIL #49194)
      { ok: eq(r.place.triedHosts, ['hand-a']), reason: 'the failed host was not recorded on the goals' },
      { ok: r.allFail.outcome === 'refused' && r.allFail.why === `hand-a: ${NO_CHECKOUT} · hand-b: ssh: connect to host hand-b port 22: Connection timed out`, reason: 'every host failing did not end as refused with each reason' },
      { ok: r.died.batch === 'refused' && eq(r.died.goals, ['verified', 'verified']) && eq(r.died.triedHosts, ['hand-a']) && r.died.event === 'zsh:1: command not found: setsid', reason: 'a batch that died on launch kept its host instead of releasing it' },
      { ok: r.checkout.worktree.rc === 0 && r.checkout.worktree.head === r.checkout.main && r.checkout.worktree.isWorktree, reason: 'a host with an HQ bare repo did not get a worktree checkout on origin/main' },
      { ok: r.checkout.clone.rc === 0 && r.checkout.clone.head === r.checkout.main, reason: 'a host with nothing did not get a clone on origin/main' },
      { ok: r.checkout.again.rc === 0 && r.checkout.again.head === 'main2', reason: 'an existing checkout was not moved to the new origin/main' },
    ];
    for (const check of checks) ctx.recorder.event('conductor.check', check);
    const failed = checks.find(c => !c.ok);
    return failed ? { ok: false, diff: `${failed.reason} — ${JSON.stringify(r).slice(0, 900)}`, reason: failed.reason } : { ok: true };
  },
}];
