// PROMISE-KEPT-DSP-KPI-PICKABLE-HONEST — Only live in-progress conductor goals count as taken; ended and card goals release even with open PRs.
// Drives the shipped fleet-conductor read ⊕ route entry points (nodeRead · nodeRoute) against fake ports in ctx.universeRoot.
//   C1  only live, in-progress goals count as taken; done, failed, card, and carded goals release even with open PRs;
//       the unpickable-reason distribution's (supply.why) taken:* count equals the actual number of in-progress goals
//   E1  everything that supervisors/DSP-KPI-PICKABLE-HONEST checks still holds
//   U1  ended/card goals with open PRs are released rather than held as pr-open or live:card while repair/merged/unread/unconfirmed guards hold
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  goalHoldWhy,
  loadFleetConductorPolicy,
  nodeRead,
  nodeRoute,
  readLedger,
  type ConductorPorts,
  type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldScenarios as dspHonestScenarios } from './dsp-kpi-pickable-honest.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-25T08:00:00Z');
const row = (id: string, status: GoalRow['status'], pr: number | null, kind = 'implement'): GoalRow => ({
  id,
  version: '0.4.28',
  kind,
  world: 'ops',
  priority: 'P0',
  title: id,
  done: `${id} works`,
  route: 'goal',
  why: 'sim',
  status,
  attempts: 2,
  summary: `${id} ended`,
  at: '2026-12-24T00:00:00.000Z',
  triedHosts: [],
  ...(pr !== null ? { pr } : {}),
});

interface ReadCandidates {
  candidates: { id: string }[];
  taken: Record<string, number>;
  released: string[];
  supply?: { pickable: number | null; why: Record<string, number> };
}

const sumTakenWhy = (why: Readonly<Record<string, number>> | undefined): number =>
  Object.entries(why ?? {}).filter(([k]) => k.startsWith('taken:')).reduce((acc, [, n]) => acc + n, 0);

async function runHonestScenario(root: string, openPrs: number[] | null) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const goals: Record<string, GoalRow> = {
    'LIVE-PLACED': row('LIVE-PLACED', 'placed', null),
    'LIVE-VERIFIED': row('LIVE-VERIFIED', 'verified', null),
    'LIVE-OUTER': row('LIVE-OUTER', 'outer-check', null),
    'DONE-OPEN': row('DONE-OPEN', 'done', 9101),
    'FAILED-OPEN': row('FAILED-OPEN', 'failed', 9102),
    'CARD-OPEN': row('CARD-OPEN', 'card', 9103),
    'CARDED-OPEN': row('CARDED-OPEN', 'carded', 9104),
    'DONE-CLOSED': row('DONE-CLOSED', 'done', 9105),
    'DONE-MERGED': row('DONE-MERGED', 'done', 9106),
    'DONE-UNCONFIRMED': row('DONE-UNCONFIRMED', 'done', 9107),
    'LAND-REPAIR-9108': row('LAND-REPAIR-9108', 'done', 9108, 'repair'),
  };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  const boardIds = [...Object.keys(goals), 'FREE-READY'];
  const board = boardIds.map(id => ({
    id,
    title: id,
    status: 'yellow',
    priority: 'P0',
    doneCriterion: `${id} works`,
    contract: simCellContract(id),
  }));
  const host = { hostname: 'sim-host', cpus: 32, load1: 1, totalRamMb: 131072, freeRamMb: 120000 };
  const ports = {
    boards: () => ['0.4.28'],
    throughput: () => ({ lands: 5, target: 30 }),
    boardList: () => board.map(x => ({ ...x })),
    boardSet: () => true,
    hosts: () => ['sim-host'],
    batchHost: () => host,
    loadPerCpu: () => 0.03,
    preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    brain: async () => null,
    launch: () => ({ ok: true, detail: 'ok' }),
    readBatch: () => null,
    pregateStart: () => ({ ok: true, detail: 'sim' }),
    pregatePoll: () => null,
    prReady: () => false,
    mail: () => false,
    prView: (pr: number) => (pr === 9105 ? { state: 'CLOSED', isDraft: false, head: 'h' } : null),
    openPrsStrict: () =>
      openPrs === null
        ? null
        : { prs: openPrs.map(number => ({ number, title: `PR ${number}`, body: '' })), fetchedAt: NOW.getTime() + 30_000 },
    mergedPrs: () => new Set([9106]),
  } as unknown as ConductorPorts;
  const d = { dir, now: NOW, policy: loadFleetConductorPolicy(), ports, runId: 'sim-promise-kept-dsp-honest' };
  await nodeRead(d);
  const first = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as ReadCandidates;
  nodeRoute(d);
  const afterRoute = readLedger(d).goals;
  // Second tick: retaken goals are now live (routed) and must not release again.
  await nodeRead({ ...d, now: new Date(NOW.getTime() + 60_000) });
  const second = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as ReadCandidates;
  return {
    picked: first.candidates.map(x => x.id).sort(),
    released: first.released,
    taken: first.taken,
    supplyPickable: first.supply?.pickable ?? null,
    supplyTaken: sumTakenWhy(first.supply?.why),
    supplyTakenKeys: Object.keys(first.supply?.why ?? {}).filter(k => k.startsWith('taken:')).sort(),
    routedStatuses: ['DONE-OPEN', 'FAILED-OPEN', 'CARD-OPEN', 'CARDED-OPEN', 'DONE-CLOSED', 'FREE-READY'].map(
      id => `${id}:${afterRoute[id]?.status ?? 'missing'}`,
    ),
    secondTickReleased: second.released,
    secondTickSupplyTaken: sumTakenWhy(second.supply?.why),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-DSP-KPI-PICKABLE-HONEST',
    title: 'Only live in-progress conductor goals count as taken; ended and card goals release even with open PRs',
    async run(ctx): Promise<SimWorldScenarioOutcome> {
      // E1: Everything that supervisors/DSP-KPI-PICKABLE-HONEST checks still holds.
      const baseline = await dspHonestScenarios[0]!.run(ctx);
      if (!baseline.ok) return baseline;

      const root = mkdtempSync(join(ctx.universeRoot, 'promise-kept-dsp-honest-'));
      const policy = loadFleetConductorPolicy();
      const open = new Set([9101, 9102, 9103, 9104, 9108]);
      const merged = new Set([9106]);

      // U1: Direct predicate check on ended/card goals with open PRs vs live & guarded goals.
      const direct = {
        doneOpen: goalHoldWhy(row('DONE-OPEN', 'done', 9101), open, merged, policy),
        failedOpen: goalHoldWhy(row('FAILED-OPEN', 'failed', 9102), open, merged, policy),
        cardOpen: goalHoldWhy(row('CARD-OPEN', 'card', 9103), open, merged, policy),
        cardedOpen: goalHoldWhy(row('CARDED-OPEN', 'carded', 9104), open, merged, policy),
        livePlaced: goalHoldWhy(row('LIVE-PLACED', 'placed', null), open, merged, policy),
        liveOuter: goalHoldWhy(row('LIVE-OUTER', 'outer-check', null), open, merged, policy),
        repairOpen: goalHoldWhy(row('LAND-REPAIR-9108', 'done', 9108, 'repair'), open, merged, policy),
        doneMerged: goalHoldWhy(row('DONE-MERGED', 'done', 9106), open, merged, policy),
        doneUnread: goalHoldWhy(row('DONE-OPEN', 'done', 9101), null, merged, policy),
      };
      const expectedDirect = {
        doneOpen: null,
        failedOpen: null,
        cardOpen: null,
        cardedOpen: null,
        livePlaced: 'live:placed',
        liveOuter: 'live:outer-check',
        repairOpen: 'repair',
        doneMerged: 'merged',
        doneUnread: 'pr-unread',
      };
      if (JSON.stringify(direct) !== JSON.stringify(expectedDirect)) {
        return simWorldFailure(
          'goalHoldWhy did not release ended/card open-PR goals or loosened a guard',
          `expected ${JSON.stringify(expectedDirect)} got ${JSON.stringify(direct)}`,
        );
      }

      // C1: Full shipped nodeRead + nodeRoute path with known open PRs and with unread snapshot.
      const known = await runHonestScenario(join(root, 'known'), [9101, 9102, 9103, 9104, 9108]);
      const unread = await runHonestScenario(join(root, 'unread'), null);
      ctx.recorder.event('promise-kept-dsp-kpi-pickable-honest', { direct, known, unread });

      const expectedKnown = {
        picked: ['CARD-OPEN', 'CARDED-OPEN', 'DONE-CLOSED', 'DONE-OPEN', 'FAILED-OPEN', 'FREE-READY'],
        released: ['CARD-OPEN', 'CARDED-OPEN', 'DONE-CLOSED', 'DONE-OPEN', 'FAILED-OPEN'],
        taken: { 'live:placed': 1, 'live:verified': 1, 'live:outer-check': 1, merged: 1, 'pr-unconfirmed': 1, repair: 1 },
        supplyPickable: 6,
        supplyTaken: 3,
        supplyTakenKeys: ['taken:outer-check', 'taken:placed', 'taken:verified'],
        routedStatuses: [
          'DONE-OPEN:routed',
          'FAILED-OPEN:routed',
          'CARD-OPEN:routed',
          'CARDED-OPEN:routed',
          'DONE-CLOSED:routed',
          'FREE-READY:routed',
        ],
        secondTickReleased: [] as string[],
        secondTickSupplyTaken: 9,
      };
      if (JSON.stringify(known) !== JSON.stringify(expectedKnown)) {
        return simWorldFailure(
          'known open-PR scenario mismatch',
          `expected ${JSON.stringify(expectedKnown)} got ${JSON.stringify(known)}`,
        );
      }

      const expectedUnread = {
        picked: ['FREE-READY'],
        released: [] as string[],
        taken: { 'live:placed': 1, 'live:verified': 1, 'live:outer-check': 1, 'pr-unread': 7, repair: 1 },
        supplyPickable: 1,
        supplyTaken: 3,
        supplyTakenKeys: ['taken:outer-check', 'taken:placed', 'taken:verified'],
        routedStatuses: [
          'DONE-OPEN:done',
          'FAILED-OPEN:failed',
          'CARD-OPEN:card',
          'CARDED-OPEN:carded',
          'DONE-CLOSED:done',
          'FREE-READY:routed',
        ],
        secondTickReleased: [] as string[],
        secondTickSupplyTaken: 4,
      };
      if (JSON.stringify(unread) !== JSON.stringify(expectedUnread)) {
        return simWorldFailure(
          'unread snapshot guard mismatch',
          `expected ${JSON.stringify(expectedUnread)} got ${JSON.stringify(unread)}`,
        );
      }

      return { ok: true };
    },
  },
];
