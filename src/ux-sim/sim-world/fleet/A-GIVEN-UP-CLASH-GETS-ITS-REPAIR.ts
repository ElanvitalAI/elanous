// 1 January 11:45: 17 green pull requests clashed with main, the landing passed them over in every round, and no repair of them started. The clash line had given
// their heads up, and their queue rows waited for a new head, which only a repair makes.
// Real: the git history and its clashes, the record of the clash line, the read node and the place node. Made up: GitHub's list, the queue file's text, the server.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { clashFiles, givenUpClashes } from '../../../kit/fleet-conductor/clash-repair.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, runConductorNode, type ConductorDeps, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { eligibleMove } from '../../../land-graph/smart-merge/head-move.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'A-GIVEN-UP-CLASH-GETS-ITS-REPAIR';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A green pull request whose clash was given up gets its repair, whatever its queue row says', async run(ctx) {
  try {
    const repo = join(ctx.universeRoot, 'repo'), root = join(ctx.universeRoot, 'state'), dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(repo, { recursive: true }); mkdirSync(dir, { recursive: true });
    const git = (...args: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const put = (file: string, text: string): string => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); git('add', '.'); git('commit', '-qm', text); return git('rev-parse', 'HEAD'); };
    git('init', '-q', '-b', 'main'); git('remote', 'add', 'origin', repo);
    const base = put('src/a.ts', 'base\n'), at = new Date().toISOString(), id = (pr: number): string => `LAND-REPAIR-${pr}`;
    // 51 its goal ended at the queue row · 52 its repair was done, main moved later · 53 no goal yet · 54 the line solves it now · 55 main merges by now
    // 56 somebody holds it · 57 it has a new head since · 58 it waits in the line again · 59 a draft · 60 its repair is at work
    const prs = [51, 52, 53, 54, 55, 56, 57, 58, 59, 60], heads: Record<number, string> = {};
    for (const pr of prs) { git('checkout', '-q', '-b', `fleet/pr-${pr}`, base); heads[pr] = put(pr === 55 ? 'src/b.ts' : 'src/a.ts', `work of ${pr}\n`); }
    git('checkout', '-q', 'main'); put('src/a.ts', 'main went on\n');
    const policy0 = loadFleetConductorPolicy(), policy = { ...policy0, ship: { ...policy0.ship, cwd: '{seatState}/repo' }, yield: { ...policy0.yield, capsuleShare: 0 } };
    const row = (pr: number, event: string, head = heads[pr]!) => JSON.stringify({ at: +new Date(at), observed: 1, pr, head, event, ...(event === 'clash' ? { why: 'given up after 1 try: merge-conflict' } : {}) });
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'head-moves.jsonl'), [...[51, 52, 53, 54, 55, 56, 58, 59, 60].map(pr => row(pr, 'clash')), row(57, 'clash', 'e'.repeat(40)), row(54, 'submitted'), row(58, 'queued')].join('\n') + '\n');
    const goal = (pr: number, status: string, why = ''): Ledger['goals'][string] => ({ id: id(pr), kind: 'land-repair', title: `repair #${pr}`, version: 'elan', world: 'land', priority: 'P0', done: '', route: 'goal', why, status, attempts: 0, at, triedHosts: [], goal: 'x' } as Ledger['goals'][string]);
    const goals: Ledger['goals'] = { [id(51)]: goal(51, 'carded', 'the owner\'s lane, never pushed'), [id(60)]: goal(60, 'placed') };
    for (const pr of [52, 54, 55, 56, 57, 58, 59]) goals[id(pr)] = goal(pr, 'done');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {} }));
    // every one of them has a queue row with the receipt of its head
    const lane = prs.map(pr => `${pr}|p0 green-intake head=${heads[pr]!.slice(0, 12)} receipt=${pr}-r green=x`).join('\n') + '\n';
    const prView = (pr: number) => heads[pr] ? { state: 'OPEN', isDraft: pr === 59, head: heads[pr]!, branch: `fleet/pr-${pr}`, title: `work ${pr}`, labels: [], base: 'main', body: '', isCrossRepository: false, changedFiles: 1 } : null;
    const launched: (number | null)[] = [];
    const ports = {
      boards: () => [], boardList: () => [], prView, hqLaneText: () => lane, landHold: (pr: number) => pr === 56 ? 'read it first' : null,
      openPrs: () => prs.map(pr => ({ number: pr, state: 'OPEN', headRefOid: heads[pr], headRefName: `fleet/pr-${pr}`, baseRefName: 'main', isDraft: pr === 59, title: `work ${pr}`, labels: [], body: '', isCrossRepository: false, changedFiles: 1 })),
      givenUpClashes: () => givenUpClashes(root), clashFiles: (main: string, head: string) => clashFiles(repo, main, head),
      hosts: () => ['fleet-worker'], preemptible: () => false, missionAvailable: () => ({ door: 'native', why: 'sim' }), accountPin: () => ({ account: null, why: 'sim' }),
      launch: () => { throw new Error('a mission is asked for here'); }, readMission: () => ({ status: 'running', id: 'sim-mission' }), prComment: () => true, mail: () => true,
      launchMission: (_h: string, _b: string, _t: string, _l: unknown, pr: number | null) => { launched.push(pr); return { ok: true, id: `m${pr}` }; },
    } as unknown as ConductorDeps['ports'];
    // The shipped policy names its checkout with a mark for the seat folder. With a plain path here the scene was green while HQ never read main (1 January).
    const d: ConductorDeps = { dir, now: new Date(), policy, runId: 'sim-run', ports, seatState: ctx.universeRoot };
    const status = (pr: number) => readLedger(d).goals[id(pr)]?.status;

    await runConductorNode('read', d);
    assert.deepEqual(prs.filter(pr => status(pr) === 'routed'), [51, 52, 53], `given up, open, free and still a clash: these three get a repair\n${readFileSync(join(dir, 'events.jsonl'), 'utf8').slice(0, 2000)}`);
    assert.equal(status(54), 'done', 'a head that the line solves now is the line\'s'); assert.equal(status(58), 'done', 'so is one that waits there');
    assert.equal(status(55), 'done', 'main merges: nothing to repair'); assert.equal(status(56), 'done', 'a held one waits for its reader');
    assert.equal(status(57), 'done', 'a new head begins again'); assert.equal(status(59), 'done'); assert.equal(status(60), 'placed');
    const opened = readLedger(d).goals[id(52)]!;
    assert.match(opened.done, /merges cleanly with main\. Conflicting files: src\/a\.ts/u); assert.equal(opened.repairHead, heads[52]);

    // The queue row forbids nothing at the head that was given up, and everything at a head that is still looked at.
    const place = (pr: number): ReturnType<typeof status> => {
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id(pr)]: { ...goal(pr, 'verified'), goal: policy.templates['land-repair']!.split('{{id}}').join(id(pr)) } }, batches: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { 'land-repair': 'mission' }, spot: {} }, limited: {} }));
      nodePlace(d); return status(pr);
    };
    assert.equal(place(51), 'placed', readLedger(d).goals[id(51)]?.why);
    assert.equal(place(54), 'carded'); assert.match(readLedger(d).goals[id(54)]!.why, /on hq-lane with a receipt at its head/u);
    assert.deepEqual(launched, [51]);

    // A proposal of the fleet that stands on main and is green goes the road of every clash. Without the receipt, or as a draft, it does not.
    const proposal: PrInfo = { number: 61, head: heads[51]!, base: 'main', draft: false, state: 'OPEN', title: 'fleet proposal for #58066', files: [], headRef: 'fleet/proposal-58066-x', headMove: 'CONFLICTING' } as unknown as PrInfo;
    assert.deepEqual([eligibleMove(proposal, true), eligibleMove(proposal, true, true), eligibleMove({ ...proposal, draft: true }, true, true)], [false, true, false]);
    return { ok: true };
  } catch (error) { return simWorldFailure(String((error as Error)?.stack ?? error).replace(/\s+/g, ' ').slice(0, 700)); }
} }];
