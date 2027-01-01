// OWN-PR-CONFLICT-REPAIRS-ITSELF: a pull request of the fleet that main refuses is repaired by the fleet, without a board and without a person.
// 12-23: #52710 and #52712 opened in conflict with main; the gate said so 20 minutes later, and the repair went to a board that was closed.
// Real: the ship round, the push and the merge check of HQ, the route, write, verify, place, harvest and pregate nodes, between git repositories.
// Synthetic: GitHub's list, the ssh hop, the gate's answer and the work of the body.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveShipToHq, loadFleetConductorPolicy, nodeHarvest, nodePlace, nodePregate, readLedger, runConductorNode, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'worker-1', START = Date.parse('2026-12-23T00:00:00Z'), PR = 77, ID = `LAND-REPAIR-${PR}`;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** One cell that a body finished on its host. `main` = what main got meanwhile; `opener` = whose branch the pull request has. */
export function world(root: string, main: 'same file' | 'other file', opener: 'fleet' | 'seat' = 'fleet') {
  const at = (d: string) => join(root, d), origin = at('origin.git'), hq = at('hq'), host = at('host'), seed = at('seed'), dir = at('state/loop-agents/fleet-conductor');
  for (const d of [seed, dir]) mkdirSync(d, { recursive: true });
  const commit = (cwd: string, file: string, text: string) => { writeFileSync(join(cwd, file), text); git(cwd, 'add', '.'); git(cwd, 'commit', '-qm', `${file}: ${text.trim()}`); };
  git(seed, 'init', '-q', '-b', 'main'); commit(seed, 'chain.ts', 'one\n'); commit(seed, 'other.ts', 'one\n');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin); git(seed, 'remote', 'add', 'origin', origin); git(seed, 'push', '-q', 'origin', 'main');
  for (const d of [hq, host]) git(root, 'clone', '-q', origin, d);
  git(host, 'checkout', '-q', '-b', 'capsule/cell'); commit(host, 'chain.ts', 'the cell\n'); git(host, 'checkout', '-q', '--detach');
  const mainGoesOn = (file: string) => { commit(seed, file, 'main went on\n'); git(seed, 'push', '-q', 'origin', 'main'); };
  mainGoesOn(main === 'same file' ? 'chain.ts' : 'other.ts');
  const hop = at('hop'); writeFileSync(hop, '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o700 });
  const shipped = loadFleetConductorPolicy(), policy = { ...shipped, placement: { ...shipped.placement, remoteRepo: host, hostBatchesMax: 1 }, ship: { ...shipped.ship, cwd: hq, gitSsh: hop } };
  const goal = (id: string, more: Partial<GoalRow>): GoalRow => ({ id, version: '0.4.25', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: 'it works', route: 'goal', why: '', status: 'verified', attempts: 0, at: new Date(START).toISOString(), triedHosts: [], goal: `# ${id}\n\nDo it.`, ...more });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {}, goals: {
    CELL: goal('CELL', { status: 'ship', ship: { host: HOST, branch: 'capsule/cell', tries: 0 } }), 'NEW-CELL': goal('NEW-CELL', { rosterRank: 1 }) } }));
  const tip = () => git(origin, 'rev-parse', 'capsule/cell'), boards: string[] = [], gates: number[] = [], answers: Record<string, string> = {};
  const readied: number[] = [], views: number[] = [];
  let hold: string | null = null;
  let opened = false, red: { rc: number; lastLine: string; receipt: string } | null = null;
  const gh = ((args: readonly string[]) => {
    if (args[1] === 'create') opened = true;
    const url = `https://github.com/acme/repo/pull/${PR}`;
    return { ok: true, stderr: Buffer.from(''), stdout: Buffer.from(args[1] === 'create' ? url : JSON.stringify(opened ? [{ number: PR, url, state: 'OPEN', headRefOid: tip() }] : [])) };
  }) as unknown as NonNullable<Parameters<typeof liveShipToHq>[3]>;
  const launches: { batch: string; goals: readonly BatchGoalRow[] }[] = [];
  const ports = {
    boards: () => ['0.4.25'], throughput: () => ({ lands: 0, target: 20 }), boardList: () => [], boardSet: () => true, brain: async () => null, mail: () => false, mergedOnMain: () => false,
    hosts: () => [HOST], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 16 }), accountPin: () => ({ account: null, why: 'sim', brain: { route: 'sim', payer: 'sim' } }),
    launch: (_h: string, batch: string, goals: readonly BatchGoalRow[]) => { launches.push({ batch, goals }); return { ok: true, detail: 'launched' }; }, readBatch: (_h: string, batch: string) => answers[batch] ?? null,
    pregateFacts: () => ({ cpus: 16, load1: 0, ramFreeMb: 65536 }), pregateStart: (pr: number) => { gates.push(pr); return { ok: true, detail: 'sim' }; }, pregatePoll: () => red,
    pregateRedEvidence: () => red && ({ receipt: red.receipt, focused: '' }), addPregateRepair: (v: string) => { boards.push(v); }, prReady: (pr: number) => { readied.push(pr); return true; }, held: () => hold, hqLaneText: () => '',
    prView: () => views.push(PR) && ({ state: 'OPEN', isDraft: true, head: tip(), branch: opener === 'fleet' ? 'capsule/cell' : 'UX/cell', base: 'main', title: 'fleet: a cell', body: '', labels: [], isCrossRepository: false }),
    shipToHq: (input: Parameters<typeof liveShipToHq>[0]) => liveShipToHq(input, policy, hq, gh),
  } as unknown as ConductorPorts;
  let minute = 0;
  const d = (): ConductorDeps => ({ now: new Date(START + ++minute * 60_000), dir, runId: 'sim', policy, ports });
  return { boards, gates, tip, readied, views, dir, deps: d, holds: (why: string) => { hold = why; }, gatePasses: () => { red = { rc: 0, receipt: '', lastLine: JSON.stringify({ status: policy.pregate.passStatus, head: tip() }) }; }, mainGoesOn, ship: () => nodeShipRound(d()), pregate: () => nodePregate(d()),
    place: async () => { for (const node of ['route', 'write', 'verify'] as const) await runConductorNode(node, d()); const from = launches.length; nodePlace(d()); return launches.slice(from); },
    /** The gate answers for the head it was given. */
    gateSaysConflict: () => {
      const receipt = JSON.stringify({ status: 'RED', pr: PR, head: tip(), failure: 'MAIN_MERGE_CONFLICT', steps: [{ name: 'merge-main', exit: 1 }] });
      red = { rc: 1, receipt, lastLine: JSON.stringify({ status: 'RED', head: tip(), receipt: '/var/gate/receipt.json', receiptSha256: createHash('sha256').update(receipt).digest('hex') }) };
    },
    /** As the ledger stood on 12-23: the repair went to a board, and no goal came of it. */
    lose: () => { const l = readLedger(d()); delete l.goals[ID]; Object.assign(l.pregates[String(PR)]!, { state: 'red', head: tip(), host: HOST, repairCell: ID }); writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l)); red = null; },
    moves: () => { git(host, 'fetch', '-q', 'origin'); git(host, 'checkout', '-q', '-B', 'fix', 'origin/capsule/cell'); commit(host, 'other.ts', 'more\n'); git(host, 'push', '-q', 'origin', 'HEAD:refs/heads/capsule/cell'); },
    /** The body merges main with both sides kept, and pushes to the branch as a fleet body on a host with a login does. */
    repair: (x: { batch: string }) => {
      git(host, 'fetch', '-q', 'origin'); git(host, 'checkout', '-q', '-B', 'fix', 'origin/capsule/cell');
      try { git(host, 'merge', '-q', '--no-edit', 'origin/main'); } catch { commit(host, 'chain.ts', 'the cell\nmain went on\n'); }
      git(host, 'push', '-q', 'origin', 'HEAD:refs/heads/capsule/cell');
      answers[x.batch] = `batch\n${JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: ID, state: 'done', summary: `CHILD_RESULT ${ID} pr=${PR} head=${tip()} tests=1/0 both sides kept` }] })}`;
    },
    harvest: () => nodeHarvest(d()), goal: (id = ID) => readLedger(d()).goals[id], row: () => readLedger(d()).pregates[String(PR)], log: () => readFileSync(join(dir, 'events.jsonl'), 'utf8') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OWN-PR-CONFLICT-REPAIRS-ITSELF', title: 'A pull request of the fleet that conflicts with main is repaired by the fleet itself',
  async run(ctx) {
    const previous = getTestStateRoot(), root = ctx.universeRoot; setTestStateRoot(join(root, 'test-state'));
    try {
      // main took the same file: the conflict is known as the pull request opens, no gate runs for it, and the repair starts in the next look
      const a = world(join(root, 'opens'), 'same file'); await a.ship();
      const opens = [a.goal('CELL')!.status, a.row()!.state, a.row()!.repairCell, a.goal()?.status, /conflicts with main in chain\.ts/.test(a.goal()?.title ?? '')];
      a.pregate(); a.pregate(); const [first] = await a.place(), text = first?.goals[0];
      a.pregate(); const repeated = await a.place();
      const starts = [a.gates.length, a.boards.length, text?.id, text?.pr, text?.goal.includes('it conflicts with main in chain.ts'), first?.goals.map(g => g.id).join(), repeated.length];
      const was = a.tip(); if (first) a.repair(first); a.harvest();
      const mended = [a.goal()?.status, a.tip() !== was, a.row()!.state, a.row()!.repairCell ?? null]; a.pregate();
      const gated = [a.gates.join(), a.row()!.state];
      // main went on somewhere else: nothing to repair, the gate runs as before
      const b = world(join(root, 'clean'), 'other file'); await b.ship(); b.pregate();
      const clean = [b.goal('CELL')!.status, b.row()!.state, b.goal() ?? null, b.gates.join()];
      // main takes the file while the gate waits: its answer makes the goal here, also when the board of that version is closed
      b.mainGoesOn('chain.ts'); b.gateSaysConflict(); b.pregate();
      const later = [b.row()!.repairCell, b.goal()?.status, b.boards.length, /MAIN_MERGE_CONFLICT \(merge-main\)/.test(b.goal()?.title ?? ''), (await b.place())[0]?.goals[0]?.id];
      // a pull request on a seat's branch keeps the way over its board
      const c = world(join(root, 'seat'), 'other file', 'seat'); await c.ship(); c.pregate(); c.gateSaysConflict(); c.pregate();
      const seat = [c.goal() ?? null, c.boards.join()];
      // a repair that a board swallowed before this change starts too, a seat's does not; and a head that moved since goes to the gate again
      const e = world(join(root, 'lost'), 'other file'); await e.ship(); e.lose(); e.pregate();
      const f = world(join(root, 'lost-seat'), 'other file', 'seat'); await f.ship(); f.lose(); f.pregate();
      const lost = [e.goal()?.status, e.row()!.repairCell, f.goal() ?? null, f.row()!.boardRepair, f.boards.length];
      e.lose(); e.moves(); e.pregate();
      const moved = [e.goal() ?? null, e.row()!.state, e.row()!.repairCell ?? null, e.gates.join()];
      const got = { opens, starts, mended, gated, clean, later, seat, lost, moved };
      const want = { opens: ['done', 'red', ID, 'routed', true], starts: [0, 0, ID, PR, true, `${ID},NEW-CELL`, 0], mended: ['done', true, 'queued', null], gated: ['77', 'running'],
        clean: ['done', 'running', null, '77'], later: [ID, 'routed', 0, true, ID], seat: [null, '0.4.25'], lost: ['routed', ID, null, true, 0], moved: [null, 'running', null, '77'] };
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true as const } : simWorldFailure('OWN-PR-CONFLICT', `${JSON.stringify(got)}\n${a.log().slice(-1500)}\n${b.log().slice(-900)}`);
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
