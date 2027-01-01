// GOAL-CASE-REPAIR-27307D35-17942-1-PROOF — Gateway repair refusal names which verification check failed
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildShipInput,
  loadFleetConductorPolicy,
  readLedger,
  sendShip,
  takeShipTicketsFromLedger,
  writeShipResultToLedger,
  type ConductorDeps,
  type ConductorPorts,
  type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { settleOutcomes } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import { loadMissionHarvestPolicy } from '../../../kit/fleet-conductor/mission-harvest.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD_A = '1'.repeat(40);
const HEAD_B = '2'.repeat(40);
const START_A = '3'.repeat(40);
const TIP_A = '4'.repeat(40);
const WRONG_PIN = '5'.repeat(40);
const NOW = '2026-12-31T04:00:00.000Z';

type CaseKind =
  | 'missing-repair'
  | 'pr-mismatch'
  | 'head-mismatch'
  | 'pin-mismatch'
  | 'mission-present'
  | 'repair-key-present'
  | 'valid';

const EXPECTED: ReadonlyArray<readonly [Exclude<CaseKind, 'valid'>, string]> = [
  ['missing-repair', 'repair metadata is missing'],
  ['pr-mismatch', 'PR differs'],
  ['head-mismatch', 'recorded repair head differs'],
  ['pin-mismatch', 'starting pin differs'],
  ['mission-present', 'mission is unexpectedly present'],
  ['repair-key-present', 'repair key is unexpectedly present'],
];

function setupCase(root: string, kind: CaseKind): { d: ConductorDeps; l: Ledger; shipCalls: number[] } {
  const dir = join(root, kind, 'loop-agents', 'fleet-conductor');
  const policy = loadFleetConductorPolicy();
  const shipCalls: number[] = [];
  const goalId = 'LAND-REPAIR-42';
  const branch = 'fleet/part-42';
  const isValid = kind === 'valid';
  const gatewayRepair = kind === 'missing-repair'
    ? undefined
    : {
        pr: kind === 'pr-mismatch' ? 99 : 42,
        branch,
        head: HEAD_A,
        ...(kind === 'pin-mismatch' || isValid ? { start: START_A } : {}),
      };
  const repairHeads = { [goalId]: kind === 'head-mismatch' ? HEAD_B : HEAD_A };
  const pinFrom = kind === 'pin-mismatch' ? WRONG_PIN : (isValid ? START_A : HEAD_A);
  const ledger: Ledger = {
    pregates: {},
    goals: {
      [goalId]: {
        id: goalId,
        title: 'Repair PR #42',
        version: '0.4.33',
        kind: 'land-repair',
        world: 'fleet',
        priority: 'P0',
        done: 'PR #42 passes',
        route: 'goal',
        why: '',
        status: 'ship',
        attempts: 0,
        at: NOW,
        triedHosts: [],
        batch: 'b1',
        summary: `CAPSULE_SHIP branch=${branch} base=${pinFrom} tip=${TIP_A}`,
        ...(kind === 'repair-key-present' ? { repairKey: 'rk-42' } : {}),
        ship: {
          host: 'spot-1',
          branch,
          tries: 0,
          ...(kind === 'mission-present' ? { mission: { seat: 'OP', batch: 'b1', head: TIP_A } } : {}),
        },
      },
    },
    batches: {
      b1: {
        id: 'b1',
        host: 'spot-1',
        goals: [goalId],
        at: NOW,
        state: 'harvested',
        account: null,
        gateway: true,
        ...(gatewayRepair ? { gatewayRepair } : {}),
        repairHeads,
        outcomes: [{ goal: goalId, class: 'handed-over', reason: 'handed over to HQ', wallMin: null, peakRssMb: null, body: 'child-harness' }],
      },
    },
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
  const ports = {
    hosts: () => ['spot-1'],
    mail: () => true,
    shipToHq: (input: { branch: string }) => {
      shipCalls.push(1);
      return { ok: true as const, pr: 42, head: TIP_A, branch: input.branch };
    },
  } as unknown as ConductorPorts;
  const d: ConductorDeps = { dir, now: new Date(NOW), runId: 'sim-run', policy, ports, ...(kind === 'mission-present' ? { missionHarvest: loadMissionHarvestPolicy() } : {}) };
  return { d, l: readLedger({ dir }), shipCalls };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-27307D35-17942-1-PROOF',
    title: 'Gateway repair refusal names which verification check failed',
    async run(ctx) {
      const seenDetails = new Set<string>();
      for (const [kind, fragment] of EXPECTED) {
        const { d, l, shipCalls } = setupCase(ctx.universeRoot, kind);
        const job = takeShipTicketsFromLedger(d, l)[0]!;
        if (!job.invalid) return simWorldFailure(`${kind}: expected invalid ticket`, `expected ${kind} ticket to be invalid`);
        const built = buildShipInput(d, job);
        if (built.ok) return simWorldFailure(`${kind}: expected refusal`, `expected ${kind} buildShipInput to fail`);
        if (!built.detail.includes('Unverified gateway repair target:') || !built.detail.includes(fragment)) {
          return simWorldFailure(
            `${kind}: refusal detail missing "${fragment}" (got "${built.detail}")`,
            `refusal detail did not identify ${fragment}`,
          );
        }
        const result = await sendShip(d, job);
        if (shipCalls.length !== 0 || result.ok) {
          return simWorldFailure(`${kind}: ship port was called or succeeded`, `invalid ticket reached ship port`);
        }
        writeShipResultToLedger(d, l, job, result, []);
        settleOutcomes(l.batches, l.goals);
        const shipWhy = l.goals['LAND-REPAIR-42']?.ship?.why ?? '';
        const outcomeReason = l.batches.b1?.outcomes?.[0]?.reason ?? '';
        const events = readFileSync(join(d.dir, 'events.jsonl'), 'utf8');
        if (!shipWhy.includes(fragment) || !outcomeReason.includes(fragment) || !events.includes(fragment)) {
          return simWorldFailure(`${kind}: recorded ship failure omitted "${fragment}"`, `recorded failure omitted ${fragment}`);
        }
        seenDetails.add(built.detail);
        ctx.recorder.event('refusal-diagnostic', { kind, detail: built.detail });
      }
      if (seenDetails.size !== EXPECTED.length) {
        return simWorldFailure('refusal details were not distinct', `expected ${EXPECTED.length} distinct details, got ${seenDetails.size}`);
      }

      const valid = setupCase(ctx.universeRoot, 'valid');
      const validJob = takeShipTicketsFromLedger(valid.d, valid.l)[0]!;
      if (validJob.invalid) return simWorldFailure('valid ticket was marked invalid', `valid ticket invalid: ${validJob.invalidReason ?? ''}`);
      const validRes = await sendShip(valid.d, validJob);
      if (valid.shipCalls.length !== 1 || !validRes.ok) {
        return simWorldFailure('valid ticket did not reach ship port', 'valid ticket failed to ship');
      }
      const shipped = writeShipResultToLedger(valid.d, valid.l, validJob, validRes, []);
      if (shipped !== '#42' || valid.l.goals['LAND-REPAIR-42']?.pr !== 42) {
        return simWorldFailure(`valid ticket wrote ${shipped}`, 'valid ticket did not record PR #42');
      }
      ctx.recorder.event('valid-shipped', { pr: 42, calls: valid.shipCalls.length });
      return { ok: true };
    },
  },
];
