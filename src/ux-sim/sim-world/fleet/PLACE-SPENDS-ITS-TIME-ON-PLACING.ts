// Done-when: with a repository that is slow to write and servers that are slow to take saved work, one round starts every goal that has a server.
// Done-when: a goal whose check fails on its own start commit is not started, although the same words pass on every other commit.
// Done-when: a server that does not take the saved work costs its own goal this start only, and the work is still there for the next one.
//
// PLACE-SPENDS-ITS-TIME-ON-PLACING (12-28). A round had 90 seconds and used 60 to 80 of them for two things inside the ledger's turn: writing the whole
// repository once for every start commit, and sending saved work to the servers one after the other. Here the real placing node, the real launch check
// and the real transfer work on git repositories of the universe. Only the cost is played: writing a whole tree and each transfer take their time.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { liveDeps, loadFleetConductorPolicy, nodePlace, readCheckpointState, readLedger, runPendingLaunches, type ConductorDeps, type ConductorPorts, type GoalRow, type LaunchJob } from '../../../kit/fleet-conductor/graph-nodes.js';
import { liveSeedResume, type CheckpointRow } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath, type SpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'PLACE-SPENDS-ITS-TIME-ON-PLACING', NOW = new Date('2026-12-28T06:00:00Z');
const GOOD = 8, WRITE_SEC = 1.2, SEND_MS = 700, BUDGET_SEC = 5; // not-policy: the costs this scene plays: GOOD × (write + send) is three times the budget
const WHO = { GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim.invalid' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...WHO } }).trim();

const scene = (i: number, imports: boolean): string => `${imports ? `import { part${i} } from "../../../part${i}.js";\nexport const uses = part${i};\n` : ''}export const simWorldScenarios = [];\n`;
const text = (i: number): string => {
  const proof = { kind: 'sim' as const, ref: `fleet/PART-${i}`, status: 'exists' as const };
  return [`# G${i}`, '', `target paths: src/part${i}.ts · src/part${i}.test.ts`, '', contractDocumentBlock({ contract: 'goal-contract@1', goal: `G${i}`, sim: { device: 'fleet', status: 'exists' },
    core: [{ id: 'C1', claim: 'The part works', security4: 'none', proof }], edges: [{ id: 'E1', case: 'The part is empty', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'The scene runs', proof }] }), ''].join('\n');
};

/** Headquarters' `git`: the real one, and a whole tree written from nothing takes WRITE_SEC. */
function slowGit(root: string): { dir: string; writes: () => number } {
  const dir = join(root, 'bin'), log = join(root, 'whole-writes'), real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  mkdirSync(dir);
  writeFileSync(join(dir, 'git'), `#!/bin/sh
whole=
for a in "$@"; do
  case "$a" in checkout-index) whole=1;; -u) [ -n "$GIT_INDEX_FILE" ] && [ ! -e "$GIT_INDEX_FILE" ] && whole=1;; esac
done
[ -n "$whole" ] && { echo x >> '${log}'; sleep ${WRITE_SEC}; }
exec '${real}' "$@"
`);
  chmodSync(join(dir, 'git'), 0o755);
  return { dir, writes: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0 };
}

export async function placeRound(root: string) {
  mkdirSync(root, { recursive: true });
  const hq = join(root, 'hq'), origin = join(root, 'origin.git'), store = join(root, 'store'), BAD = GOOD, LOST = GOOD + 1, all = GOOD + 2;
  const put = (file: string, body: string): void => { mkdirSync(join(hq, file, '..'), { recursive: true }); writeFileSync(join(hq, file), body); };
  git(root, 'init', '-q', '--bare', '-b', 'main', origin); git(root, 'init', '-q', '-b', 'main', hq);
  for (let i = 0; i < all; i++) {
    put(`src/part${i}.ts`, `export const part${i} = ${i};\n`); put(`src/part${i}.test.ts`, `export {};\n`);
    put(`src/ux-sim/sim-world/fleet/PART-${i}.ts`, scene(i, true));
    put(`src/ux-sim/worlds/packs/fleet/PART-${i}.yaml`, `schema: 1\nworld: fleet\nscenarios:\n  - id: PART-${i}\n    module: src/ux-sim/sim-world/fleet/PART-${i}.ts\n`);
  }
  git(hq, 'add', '-A'); git(hq, 'commit', '-qm', 'main'); git(hq, 'remote', 'add', 'origin', origin); git(hq, 'push', '-q', 'origin', 'main'); git(hq, 'fetch', '-q', 'origin');
  const main = git(hq, 'rev-parse', 'HEAD'), heads: string[] = [];
  const hosts = Array.from({ length: all }, (_, i) => `server-${i}`), repoOf = (host: string): string => join(root, host);
  for (const h of hosts) git(root, 'clone', '-q', origin, repoOf(h));
  // Each goal goes on from its own saved commit. In the one of BAD its scene no longer looks at the file the goal changes.
  for (let i = 0; i < all; i++) {
    git(hq, 'checkout', '-q', '-B', `saved-${i}`, main);
    put(`src/part${i}.ts`, `export const part${i} = ${i + 100};\n`);
    if (i === BAD) put(`src/ux-sim/sim-world/fleet/PART-${i}.ts`, scene(i, false));
    git(hq, 'add', '-A'); git(hq, 'commit', '-qm', `saved ${i}`); heads.push(git(hq, 'rev-parse', 'HEAD'));
  }
  git(hq, 'checkout', '-q', 'main'); git(root, 'clone', '-q', '--bare', hq, store);

  const state = join(root, 'state'), dir = join(state, 'loop-agents', 'fleet-conductor'), id = (i: number): string => `G${i}`;
  mkdirSync(dir, { recursive: true });
  const row = (i: number): GoalRow => ({ id: id(i), version: '0.4.32', kind: 'implement', world: 'fleet', priority: 'P0', title: id(i), done: 'The part works', route: 'goal', why: '', status: 'verified', cls: 'infra',
    attempts: 0, at: NOW.toISOString(), triedHosts: [], files: [`src/part${i}.ts`, `src/part${i}.test.ts`], goal: text(i) });
  const saved = (i: number): CheckpointRow => ({ goal: id(i), host: 'server-gone', ref: `refs/spot-checkpoint/server-gone/${id(i)}`, head: heads[i]!, base: main, reason: 'interval', at: NOW.toISOString() });
  const order = [0, BAD, LOST, ...Array.from({ length: GOOD - 1 }, (_, i) => i + 1)];
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(order.map(i => [id(i), row(i)])), batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'checkpoints.json'), JSON.stringify({ hosts: {}, goals: Object.fromEntries(order.map(i => [id(i), saved(i)])) }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));

  const loaded = loadFleetConductorPolicy(), shipped = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
  const policy = { ...loaded, ship: { ...loaded.ship, cwd: hq }, yield: { ...loaded.yield, explorationShare: 0 }, placement: { ...loaded.placement, placeBudgetSec: BUDGET_SEC, launchConcurrency: all } };
  const checkpoint: SpotCheckpointPolicy = { ...shipped, hq: { ...shipped.hq, store } };
  const live = liveDeps({ input: { vars: { stateRoot: state, seatState: join(root, 'seat') } } }, { policy });
  const started: { goal: string; host: string; head: string; workThere: boolean }[] = [], shut = new Set<string>();
  const ports: ConductorPorts = {
    boards: () => [], throughput: () => ({ lands: null, target: null }), boardList: () => [], boardSet: () => false, brain: async () => null, pregateStart: () => ({ ok: false, detail: 'sim' }), pregatePoll: () => null,
    prView: () => null, prReady: () => false, mail: () => false, hosts: () => hosts, batchHost: hostname => ({ hostname, totalRamMb: 65_536, freeRamMb: 60_000, cpus: 16, load1: 0 }), preemptible: () => false, githubLogin: () => true,
    accountPin: () => ({ account: null, why: 'sim' }), missionAvailable: () => ({ door: 'native', why: 'sim' }), readMission: (_h, _b, m) => ({ id: m, status: 'running' }), readBatch: () => '', launch: () => ({ ok: false, detail: 'only missions here' }),
    capsulePreflight: (host, goals, body) => ({ ...live.ports.capsulePreflight!(host, goals, body), placement: null }),
    seedResume: (host, ck) => {
      Bun.sleepSync(SEND_MS);
      if (ck.goal === id(LOST)) { shut.add(host); return { ok: false, detail: 'push: connection timed out' }; }
      return liveSeedResume(host, ck, { policy: checkpoint, storeAbs: store, remoteRepo: 'unused', url: repoOf, hqRepoAbs: hq });
    },
    launchMission: (host, _b, goal) => {
      const n = Number(/CHILD_RESULT G(\d+)/.exec(goal)?.[1]), head = heads[n] ?? '';
      let workThere = false;
      try { git(repoOf(host), 'cat-file', '-e', `${head}^{commit}`); workThere = true; } catch (error) { appendFileSync(join(root, 'missing'), String(error)); }
      started.push({ goal: id(n), host, head, workThere });
      return { ok: true, id: `m-${n}` };
    },
  };
  const d: ConductorDeps = { dir, now: NOW, runId: 'sim', policy, ports, checkpoint, deferLaunch: true };
  const slow = slowGit(root), path = process.env.PATH;
  process.env.PATH = `${slow.dir}${delimiter}${path}`;
  let jobs: LaunchJob[] = [], tookMs = 0;
  try {
    const from = Date.now();
    jobs = (nodePlace(d).queuedLaunches as LaunchJob[] | undefined) ?? [];
    tookMs = Date.now() - from;
  } finally { process.env.PATH = path; }
  const reserved = Object.values(readLedger(d).batches).flatMap(b => b.goals);
  await runPendingLaunches(d, jobs);
  const l = readLedger(d), events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { kind: string; cell?: string; error?: string; detail?: string });
  return { good: Array.from({ length: GOOD }, (_, i) => id(i)), bad: l.goals[id(BAD)]!, lost: l.goals[id(LOST)]!, lostSaved: readCheckpointState(d).goals[id(LOST)]?.head === heads[LOST], shut: [...shut],
    goals: l.goals, started, reserved, tookMs, writes: slow.writes(), events };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'One round starts every goal that has a server, although whole trees and transfers are slow',
  async run(ctx) {
    const r = await placeRound(join(ctx.universeRoot, 'round'));
    ctx.recorder.event('place-round', { started: r.started.map(s => s.goal), tookMs: r.tookMs, writes: r.writes, bad: r.bad.why, lost: r.lost.status });
    // the check of the goal's own commit still decides, and nothing of that goal was started
    assert.match(r.bad.why, /scene must import a targeted entry point/u, `the goal with the failed check: ${r.bad.status} ${r.bad.why}`);
    assert.ok(r.bad.status !== 'placed' && !r.started.some(s => s.goal === r.bad.id), 'a goal with a failed check was started');
    assert.deepEqual(r.started.map(s => s.goal).sort(), r.good, `the round started ${r.started.length} of ${r.good.length} goals in ${r.tookMs} ms and wrote ${r.writes} whole trees`);
    assert.ok(r.started.every(s => s.workThere), 'a body started before its saved work was on the server');
    assert.ok(new Set(r.started.map(s => s.host)).size > 1, 'one server took everything');
    assert.ok(r.writes <= 1, `the whole tree was written ${r.writes} times`);   // 0 = the tree of an earlier run of this process was moved
    // the server that did not take the work: the goal is in line again and nothing is lost
    assert.deepEqual([r.lost.status, r.lost.batch, r.lost.resumedFrom, r.lost.attempts, r.lost.triedHosts, r.lostSaved], ['verified', undefined, undefined, 0, [], true]);
    assert.ok(r.events.some(e => e.kind === 'resume-seed-failed' && e.cell === r.lost.id), 'the failed transfer was not said');
    return { ok: true };
  },
}];
