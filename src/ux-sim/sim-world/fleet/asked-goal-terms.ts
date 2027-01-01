// ASKED-GOAL-TERMS. S: `eln harness ask --substrate fleet` gives the conductor one goal and gives its asker a number. Q: do the asker's own terms
// (commit only · minutes · whole · stop this one) reach the body, and come back? A: the shipped door, ledger write, placing, ship and harvest
// nodes and the shipped stop script run here; servers, bodies and clocks are synthetic.
// Observation: `asked-goal-ended` and the run row. Decision: ask-terms.ts. Recovery: the copy of an ended body, named on the goal.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askedRow, askedState, askStopFile, askTerms, readAskStop, stopAsked, tellStop, type AskStop, type AskStopIo } from '../../../kit/fleet-conductor/ask-terms.js';
import { conductorOverflowFleet, withConductorLock } from '../../../kit/fleet-conductor/external-goal.js';
import { nodeHarvest, nodePlace, readLedger, sendShipHere, takeQueuedGoals, takeShipTicketsFromLedger, writeShipResultToLedger, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { queuedGoalWrites, queueGoalWrite } from '../../../kit/fleet-conductor/goal-queue.js';
import { measuresOn } from '../../../kit/fleet-conductor/measures.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { submitAskFleet } from '../../../self-dev/harness-ask-fleet.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { hostPathAbsolute } from '../../../worker/host-layout.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-24T03:00:00Z'), at = (min: number) => new Date(T0 + min * 60_000), HEAD = 'c'.repeat(40);
const REPO = join(import.meta.dir, '../../../..');

export async function world(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  const policy = loadFleetConductorPolicy(undefined, root), launched: { host: string; goal: Record<string, unknown>; env: Record<string, string> }[] = [], ships: Record<string, unknown>[] = [], ended = new Set<string>(), words = { said: 'child harness stopped: infra_interrupted' };
  const ports = { hosts: () => ['one', 'two'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 262144, freeRamMb: 262144, cpus: 64 }), mergedOnMain: () => false, mail: () => true, prView: () => null, openPrs: () => [],
    accountPin: (h: string) => ({ account: null, why: 'synthetic', brain: { route: `r-${h}`, payer: `p-${h}` } }),
    launch: (host: string, _b: string, rows: readonly object[], env: Record<string, string>) => { for (const goal of rows) launched.push({ host, goal: goal as Record<string, unknown>, env }); return { ok: true, detail: 'synthetic' }; },
    readBatch: (host: string, id: string) => { const b = readLedger({ dir } as ConductorDeps).batches[id]!; return ended.has(host) ? JSON.stringify({ batch: id, envelopes: b.goals.map(g => ({ id: g, state: 'stopped', summary: `${words.said} · branch elanous/dev/${g}`, reply: 'line one\nline two' })) }) : null; },
    fetchCheckpoints: (host: string) => ({ ok: true, refs: Object.values(readLedger({ dir } as ConductorDeps).goals).filter(g => g.host === host).map(g => ({ goal: g.id, head: HEAD, base: 'b'.repeat(40), reason: 'interruption-notice stopped action=stop', ref: `refs/elanous-checkpoint/${g.id}` })) }),
    shipToHq: (input: Record<string, unknown>) => { ships.push(input); return { ok: true, pr: input.branchOnly ? 0 : 7, head: HEAD }; } } as unknown as ConductorPorts;
  const deps = (min: number): ConductorDeps => ({ dir, runId: `ask-${min}`, now: at(min), ports, checkpoint: loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO)),
    policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 1, hostCoresPerBatch: 1 }, yield: { ...policy.yield, subagentShare: 0, explorationShare: 0 } } }) as unknown as ConductorDeps;
  const ask = async (name: string, terms: Parameters<typeof askTerms>[0] = {}, heading = `Implement ${name} in src/example/${name}.ts`): Promise<string> => {
    const read = askTerms(terms, policy.board.askMinutesMax!); if ('refused' in read) return read.refused;
    const runId = `run-${name.toLowerCase()}`, fleet = conductorOverflowFleet({ dir, staleMin: policy.lock.staleMin, policy: {} as never, world: 'ops', version: 'ask', runId, now: () => at(0) });
    const said = await submitAskFleet({ fleet, runId, goal: `${heading}\n\n${contractDocumentBlock(simCellContract(name))}`, host: 'one', why: 'sim', seat: 'OP', terms: read.terms, append: () => {} });
    return said.ok ? runId : said.refused;
  };
  const told: string[] = [];
  /** the shipped script in the home folder of that server */
  const io: AskStopIo = { work: policy.placement.remoteWork, look: run => askedRow(readLedger({ dir } as ConductorDeps).goals, run), leave: w => queueGoalWrite(dir, w), write: fn => withConductorLock(dir, 'stop', at(5), policy.lock.staleMin, fn as never), now: () => at(5), tell: (host, script, input) => {
    const home = join(root, 'home', host); mkdirSync(home, { recursive: true }); told.push(host);
    return Bun.spawnSync(['bash', '-c', script], { env: { ...process.env, HOME: home }, stdin: new TextEncoder().encode(input) }).exitCode === 0;
  } };
  return { dir, deps, ask, io, told, launched, ships, ended, words, home: (h: string) => hostPathAbsolute(policy.placement.remoteWork, join(root, 'home', h)), goal: (runId: string): GoalRow => Object.values(readLedger({ dir } as ConductorDeps).goals).find(g => g.askRunId === runId)! };
}

const CASES: Record<string, { title: string; run(root: string): Promise<unknown>; want: unknown }> = {
  'REACH-THE-BODY': { title: 'Minutes, one body and no pull request reach the server with the goal',
    async run(root) {
      const w = await world(root); await w.ask('LONG', { minutes: 200, whole: true, commitOnly: true }); nodePlace(w.deps(1));
      await w.ask('PLAIN'); nodePlace(w.deps(2));
      const [long, plain] = ['LONG', 'PLAIN'].map(n => w.launched.find(x => String(x.goal.goal).includes(`Implement ${n} `)));
      return { long: [long?.goal.timeoutMin, long?.goal.indivisible, Object.keys(long?.env ?? {}).includes('ELANOUS_CAPSULE_SHIP')], plain: [plain?.goal.timeoutMin ?? null, plain?.goal.indivisible ?? null, Object.keys(plain?.env ?? {}).includes('ELANOUS_CAPSULE_SHIP')] };
    }, want: { long: [200, true, true], plain: [null, null, false] } },
  'COMMIT-COMES-BACK': { title: 'A commit-only goal ends with its commit at HQ, no pull request and no next body',
    async run(root) {
      const w = await world(root), out: unknown[] = [];
      for (const [i, name] of ['QUIET', 'LOUD'].entries()) {
        const run = await w.ask(name, i ? {} : { commitOnly: true }), l = readLedger(w.deps(3)), g = l.goals[w.goal(run).id]!;
        g.status = 'ship'; g.host = 'one'; g.ship = { host: 'one', branch: `elanous/dev/${name}`, tries: 0, at: at(2).toISOString() } as GoalRow['ship'];
        const job = takeShipTicketsFromLedger(w.deps(3), l)[0]!; writeShipResultToLedger(w.deps(3), l, job, await sendShipHere(w.deps(3), job), []);
        writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify(l)); const said = askedState(w.dir, run, '~/work')!;
        nodePlace(w.deps(4)); out.push([said.status, said.commit, said.pr, Object.keys(l.pregates).length, w.launched.length]);
      }
      return out;
    }, want: [['done', { head: HEAD, ref: 'refs/heads/elanous/dev/QUIET' }, null, 0, 0], ['done', null, 7, 1, 0]] },
  'STOP-ONE': { title: 'Its asker ends one body by number: that one leaves its copy, the other goes on, and nobody else may end it',
    async run(root) {
      const w = await world(root), a = await w.ask('FIRST'), b = await w.ask('SECOND'); nodePlace(w.deps(1)); nodePlace(w.deps(2));
      const [ga, gb] = [w.goal(a), w.goal(b)];
      const other = stopAsked(w.io, a, 'MK', 'not mine')?.ok, mute = stopAsked(w.io, a, 'OP', ' ')?.ok, before = w.told.length, deaf = [stopAsked({ ...w.io, tell: () => false }, a, 'OP', 'the line is down')?.ok, !!w.goal(a).stopAsked].join(), yes = stopAsked(w.io, a, 'OP', 'written twice')?.ok, none = stopAsked({ ...w.io, write: () => ({ ok: false, busy: 'the conductor writes' }) }, 'run-nobody', 'OP', 'x');
      const heard = [readAskStop(ga.id, w.home(ga.host!)), readAskStop(gb.id, w.home(gb.host!))].map(x => x?.action ?? null);
      w.ended.add(ga.host!); nodeHarvest(w.deps(6)); const launches = w.launched.length; nodePlace(w.deps(7));
      const end = w.goal(a);
      return { hosts: ga.host !== gb.host, other, mute, before, deaf, yes, none, file: existsSync(askStopFile(ga.id, w.home(ga.host!))), heard, end: [end.status, end.why, end.commit?.head], goes: w.goal(b).status, again: w.launched.length - launches };
    }, want: { hosts: true, other: false, mute: false, before: 0, deaf: 'false,false', yes: true, none: null, file: true, heard: ['stop', null], end: ['failed', 'stopped by OP: written twice', HEAD], goes: 'placed', again: 0 } },
  'STOP-WAITS-ITS-TURN': { title: 'A stop asked while a round holds the ledger waits in its line: no body starts, a running one hears it at once, and one that started meanwhile is told',
    async run(root) {
      const w = await world(root), runs = await w.ask('RUNS'); nodePlace(w.deps(1)); const waits = await w.ask('WAITS'), races = await w.ask('RACES'), says: unknown[] = [];
      const ports = (min: number, deaf = false): ConductorDeps => { const d = w.deps(min); return { ...d, ports: { ...d.ports, tellStop: (host: string, goal: string, stop: AskStop) => !deaf && tellStop(w.io, host, goal, stop) } }; };
      withConductorLock(w.dir, 'a-round', at(5), w.deps(0).policy.lock.staleMin, () => {
        for (const run of [runs, waits, races]) says.push(stopAsked(w.io, run, 'OP', 'no longer needed')?.ok);
        says.push(stopAsked(w.io, waits, 'MK', 'not mine')?.ok, stopAsked(w.io, 'run-nobody', 'OP', 'x'));
      });
      const heardAtOnce = readAskStop(w.goal(runs).id, w.home(w.goal(runs).host!))?.action ?? null, unchanged = [runs, waits, races].map(r => w.goal(r).status);
      // the round that held the ledger had already chosen RACES: its body is on a server when the stop is read
      const ledger = join(w.dir, 'ledger.json'), l = JSON.parse(readFileSync(ledger, 'utf8')); Object.assign(l.goals[w.goal(races).id], { status: 'placed', host: 'two' }); writeFileSync(ledger, JSON.stringify(l));
      const d1 = ports(6, true); takeQueuedGoals(d1, readLedger(d1)); const deaf = [!!w.goal(races).stopAsked, queuedGoalWrites(w.dir).length, w.goal(waits).status, w.goal(waits).why];
      const d2 = ports(7); takeQueuedGoals(d2, readLedger(d2)); takeQueuedGoals(d2, readLedger(d2));
      return { says, heardAtOnce, unchanged, deaf, told: [!!w.goal(races).stopAsked, readAskStop(w.goal(races).id, w.home('two'))?.action ?? null, queuedGoalWrites(w.dir).length], runs: w.goal(runs).stopAsked?.why };
    }, want: { says: [true, true, true, false, null], heardAtOnce: 'stop', unchanged: ['placed', 'verified', 'verified'], deaf: [false, 1, 'failed', 'stopped by OP: no longer needed'], told: [true, 'stop', 0], runs: 'no longer needed' } },
  'ONE-BODY-ONLY': { title: 'A commit-only goal whose body did not finish ends with the copy it left, and no next body starts',
    async run(root) {
      const w = await world(root), a = await w.ask('HALF', { commitOnly: true }); nodePlace(w.deps(1)); w.ended.add(w.goal(a).host!); nodeHarvest(w.deps(3)); nodePlace(w.deps(4));
      const g = w.goal(a); return { status: g.status, head: g.commit?.head, launches: w.launched.length };
    }, want: { status: 'failed', head: HEAD, launches: 1 } },
  'REFUSED-AT-ONCE': { title: 'Too many minutes are refused before a row exists, and a waiting goal leaves the line',
    async run(root) {
      const w = await world(root), long = await w.ask('TOO-LONG', { minutes: 300 }), rows = Object.keys(readLedger({ dir: w.dir } as ConductorDeps).goals).length, a = await w.ask('WAITS'), left = stopAsked(w.io, a, 'OP', 'not needed')?.ok;
      nodePlace(w.deps(6));
      let heldAsk!: Promise<string>;
      withConductorLock(w.dir, 'other', at(0), w.deps(0).policy.lock.staleMin, () => {
        heldAsk = w.ask('QUEUED', { measures: measuresOn(['OPEN-1'], 'sim', [{ id: 'OPEN-1', status: 'yellow' }]) });
      });
      const queuedRun = await heldAsk, qState = askedState(w.dir, queuedRun, '~/work');
      return { long, rows, left, told: w.told.length, status: w.goal(a).status, launches: w.launched.length, said: JSON.parse(readFileSync(join(w.dir, 'ledger.json'), 'utf8')).goals[w.goal(a).id].why, queued: [queuedRun, qState?.status ?? null, qState?.why ?? null] };
    }, want: { long: '--minutes takes a whole number from 1 to 240', rows: 0, left: true, told: 0, status: 'failed', launches: 0, said: 'stopped by OP: not needed', queued: ['run-queued', 'verified', 'waits in the line for the conductor’s next round'] } },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, c]): SimWorldScenario => ({ id: `ASKED-GOAL-${name}`, title: c.title,
  async run(ctx) { const r = await c.run(ctx.universeRoot); ctx.recorder.event('asked-goal', r as Record<string, unknown>); return JSON.stringify(r) === JSON.stringify(c.want) ? { ok: true as const } : { ok: false as const, reason: 'the goal did not go as its asker said', diff: JSON.stringify({ r, want: c.want }) }; } }));
