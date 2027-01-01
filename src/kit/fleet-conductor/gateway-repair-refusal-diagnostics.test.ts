import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conductorTestDir } from './conductor-test-dir.js';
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
} from './graph-nodes.js';
import { settleOutcomes } from './harvest-outcomes.js';
import { loadMissionHarvestPolicy } from './mission-harvest.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const START_A = 'c'.repeat(40);
const TIP_A = 'd'.repeat(40);
const WRONG_PIN = 'e'.repeat(40);
const NOW = '2026-12-31T04:00:00.000Z';

type CaseName =
  | 'missing-repair'
  | 'pr-mismatch'
  | 'head-mismatch'
  | 'pin-mismatch'
  | 'mission-present'
  | 'repair-key-present'
  | 'valid';

function setupLedger(dir: string, kind: CaseName): { d: ConductorDeps; l: Ledger; shipCalls: number[] } {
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
  const repairHeads = {
    [goalId]: kind === 'head-mismatch' ? HEAD_B : HEAD_A,
  };
  const pinFrom = kind === 'pin-mismatch' ? WRONG_PIN : (kind === 'valid' ? START_A : HEAD_A);
  const summary = `CAPSULE_SHIP branch=${branch} base=${pinFrom} tip=${TIP_A}`;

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
        summary,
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
        outcomes: [
          { goal: goalId, class: 'handed-over', reason: 'handed over to HQ', wallMin: null, peakRssMb: null, body: 'child-harness' },
        ],
      },
    },
  };

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));

  const ports = {
    hosts: () => ['spot-1'],
    mail: () => true,
    shipToHq: (input: { goalId: string; branch: string }) => {
      shipCalls.push(1);
      return { ok: true as const, pr: 42, head: TIP_A, branch: input.branch };
    },
  } as unknown as ConductorPorts;

  const d: ConductorDeps = {
    dir,
    now: new Date(NOW),
    runId: 'test-run',
    policy,
    ports,
    ...(kind === 'mission-present' ? { missionHarvest: loadMissionHarvestPolicy() } : {}),
  };
  return { d, l: readLedger({ dir }), shipCalls };
}

const EXPECTED_FRAGMENTS: Record<Exclude<CaseName, 'valid'>, string> = {
  'missing-repair': 'repair metadata is missing',
  'pr-mismatch': 'PR differs',
  'head-mismatch': 'recorded repair head differs',
  'pin-mismatch': 'starting pin differs',
  'mission-present': 'mission is unexpectedly present',
  'repair-key-present': 'repair key is unexpectedly present',
};

test('gateway shipment receipts preserve and verify their starting pin', () => {
  const dir = conductorTestDir('gateway-receipt-formats-');
  try {
    for (const [summary, valid] of [
      [`CAPSULE_SHIP branch=fleet/part-42 head=${TIP_A} original=${START_A}`, true],
      [`CAPSULE_SHIP branch=fleet/part-42 head=${TIP_A}`, false],
      [`CAPSULE_SHIP branch=fleet/part-42 head=${TIP_A} original=${WRONG_PIN}`, false],
      [`CAPSULE_SHIP branch=fleet/part-42 base=${START_A} tip=${TIP_A}`, true],
      [`CAPSULE_SHIP branch=fleet/part-42 base=${WRONG_PIN} tip=${TIP_A}`, false],
    ] as const) {
      const { d, l } = setupLedger(dir, 'valid');
      l.goals['LAND-REPAIR-42']!.summary = summary;
      const job = takeShipTicketsFromLedger(d, l)[0]!;
      expect(job.invalid).toBe(!valid);
      if (valid) expect(job.pinTip).toBe(TIP_A);
      else expect(job.invalidReason).toContain('starting pin differs');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('gateway repair verification reports a distinct diagnostic for each mismatch and ships valid tickets', async () => {
  const details = new Map<string, string>();
  const cases: Exclude<CaseName, 'valid'>[] = [
    'missing-repair',
    'pr-mismatch',
    'head-mismatch',
    'pin-mismatch',
    'mission-present',
    'repair-key-present',
  ];

  for (const kind of cases) {
    const dir = conductorTestDir(`gateway-diag-${kind}-`);
    try {
      const { d, l, shipCalls } = setupLedger(dir, kind);
      const job = takeShipTicketsFromLedger(d, l)[0]!;
      expect(job.invalid).toBe(true);
      expect(job.invalidReason).toContain(EXPECTED_FRAGMENTS[kind]);

      const built = buildShipInput(d, job);
      expect(built.ok).toBe(false);
      if (built.ok) throw new Error('expected buildShipInput to refuse');
      expect(built.detail).toContain('Unverified gateway repair target:');
      expect(built.detail).toContain(EXPECTED_FRAGMENTS[kind]);

      const res = await sendShip(d, job);
      expect(shipCalls).toHaveLength(0);
      expect(res).toEqual({ ok: false, detail: built.detail });

      writeShipResultToLedger(d, l, job, res, []);
      settleOutcomes(l.batches, l.goals);

      expect(l.goals['LAND-REPAIR-42']?.ship?.why).toContain(EXPECTED_FRAGMENTS[kind]);
      expect(l.batches.b1?.outcomes?.[0]?.reason).toContain(`HQ ship refused: ${built.detail}; preserved branch fleet/part-42`);
      const events = readFileSync(join(dir, 'events.jsonl'), 'utf8');
      expect(events).toContain('hq-ship-failed');
      expect(events).toContain(EXPECTED_FRAGMENTS[kind]);

      details.set(kind, built.detail);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  expect(new Set(details.values()).size).toBe(cases.length);

  const validDir = conductorTestDir('gateway-diag-valid-');
  try {
    const { d, l, shipCalls } = setupLedger(validDir, 'valid');
    const job = takeShipTicketsFromLedger(d, l)[0]!;
    expect(job.invalid).toBe(false);
    expect(job.invalidReason).toBeUndefined();

    const built = buildShipInput(d, job);
    expect(built.ok).toBe(true);

    const res = await sendShip(d, job);
    expect(shipCalls).toHaveLength(1);
    expect(res).toEqual({ ok: true, pr: 42, head: TIP_A, branch: 'fleet/part-42' });

    const out = writeShipResultToLedger(d, l, job, res, []);
    expect(out).toBe('#42');
    expect(l.goals['LAND-REPAIR-42']?.pr).toBe(42);
    expect(l.batches.b1?.outcomes?.[0]?.class).toBe('pr');
  } finally {
    rmSync(validDir, { recursive: true, force: true });
  }
});
