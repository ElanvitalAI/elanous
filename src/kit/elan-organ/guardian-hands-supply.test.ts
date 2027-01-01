import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadElanLedgerPolicy, readRx, rxPath } from '../elan-ledger/index.js';
import type { OwedRx } from './rx-actor.js';
import { guardianHandsSupplyLever, liveGuardianHandsPorts, liveRunDoctorHandsPorts, runDoctorHandsSupplyLever } from './rx-levers-bodies.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const rx: OwedRx = {
  kind: 'rx',
  id: 'tc:conductor:hands@2026-12-25T00:01:00.000Z',
  organ: 'tc',
  elan: 'TC',
  kpi: 'stage_throughput:hands',
  symptom: 'working hands below target',
  actor: 'GUARDIAN',
  door: 'guardian-hands-supply',
  due: '2026-12-25T01:01:00.000Z',
  verify: 'stage_throughput:hands > 2',
  succession: ['OP'],
  step: 0,
  status: 'open',
  at: '2026-12-25T00:01:00.000Z',
};

const NOW = new Date('2026-12-25T00:02:00.000Z');

describe('guardianHandsSupplyLever', () => {
  test('claims for idle hands when live hands meet target without creating a capacity request', () => {
    let claimCalls = 0;
    let requestCalls = 0;
    const lever = guardianHandsSupplyLever({
      table: () => ({
        at: '2026-12-25T00:01:00.000Z',
        stages: [{ id: 'hands', value: 4, target: 8, red: true }],
        requests: [],
        aux: { hands_live: 8, idle_with_work_seats: ['HAND-01', 'HAND-02'] },
      }),
      claimFor: () => { claimCalls++; return { ok: true, why: 'claim-for CELL-1@HAND-01' }; },
      requestCapacity: () => { requestCalls++; return { ok: true, id: 'cap-1' }; },
    });

    const res = lever(rx, NOW);
    expect(res.ok).toBe(true);
    expect(res.why).toContain('claim-for CELL-1@HAND-01');
    expect(claimCalls).toBe(1);
    expect(requestCalls).toBe(0);
  });

  test('claims for idle hands and creates a capacity request when live hands are below target', () => {
    let claimCalls = 0;
    let requestCalls = 0;
    const lever = guardianHandsSupplyLever({
      table: () => ({
        at: '2026-12-25T00:01:00.000Z',
        stages: [{ id: 'hands', value: 2, target: 8, red: true, why: 'hands-no-pane' }],
        requests: [{ stage: 'hands', kind: 'resource', to: 'GUARDIAN' }],
        aux: { hands_live: 4, idle_with_work_seats: ['HAND-01'] },
      }),
      claimFor: () => { claimCalls++; return { ok: true, why: 'claim-for CELL-1@HAND-01' }; },
      requestCapacity: (input) => {
        requestCalls++;
        expect(input.kpi).toBe('stage_throughput:hands');
        expect(input.symptom).toContain('Hands insufficient (2/8 · live 4)');
        return { ok: true, id: `tc:stage-capacity:request:resource:hands@${input.at}` };
      },
    });

    const res = lever(rx, NOW);
    expect(res.ok).toBe(true);
    expect(res.why).toContain('claim-for CELL-1@HAND-01');
    expect(res.why).toContain('capacity-request tc:stage-capacity:request:resource:hands@2026-12-25T00:01:00.000Z -> GUARDIAN');
    expect(claimCalls).toBe(1);
    expect(requestCalls).toBe(1);
  });

  test('liveGuardianHandsPorts.requestCapacity is idempotent in elan/guardian/rx.jsonl', () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-hands-'));
    temps.push(root);
    const ports = liveGuardianHandsPorts(root);
    const input = {
      rxId: rx.id,
      at: '2026-12-25T00:01:00.000Z',
      kpi: rx.kpi,
      symptom: 'Hands insufficient (2/8 · live 4)',
      due: rx.due,
      verify: rx.verify,
      now: NOW,
    };
    expect(ports.requestCapacity(input).ok).toBe(true);
    expect(ports.requestCapacity(input).ok).toBe(true);
    const rows = readRx(rxPath(root, 'guardian', {}, loadElanLedgerPolicy()));
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({
      id: 'tc:stage-capacity:request:resource:hands@2026-12-25T00:01:00.000Z',
      actor: 'GUARDIAN',
      kpi: 'stage_throughput:hands',
    });
  });

  test('failures never return ok=true (missing table, claimFor failure, or capacity request failure)', () => {
    const noTable = guardianHandsSupplyLever({
      table: () => null,
      claimFor: () => ({ ok: true, why: 'unused' }),
      requestCapacity: () => ({ ok: true, id: 'unused' }),
    })(rx, NOW);
    expect(noTable.ok).toBe(false);

    const claimFail = guardianHandsSupplyLever({
      table: () => ({
        at: '2026-12-25T00:01:00.000Z',
        stages: [{ id: 'hands', value: 4, target: 8, red: true }],
        requests: [],
        aux: { hands_live: 8, idle_with_work_seats: ['HAND-01'] },
      }),
      claimFor: () => ({ ok: false, why: 'work next refused: empty' }),
      requestCapacity: () => ({ ok: true, id: 'unused' }),
    })(rx, NOW);
    expect(claimFail.ok).toBe(false);
    expect(claimFail.why).toContain('work next refused: empty');

    const capFail = guardianHandsSupplyLever({
      table: () => ({
        at: '2026-12-25T00:01:00.000Z',
        stages: [{ id: 'hands', value: 2, target: 8, red: true }],
        requests: [],
        aux: { hands_live: 4, idle_with_work_seats: [] },
      }),
      claimFor: () => ({ ok: true, why: 'unused' }),
      requestCapacity: () => ({ ok: false, id: 'cap-fail', why: 'guardian ledger locked' }),
    })(rx, NOW);
    expect(capFail.ok).toBe(false);
    expect(capFail.why).toContain('guardian ledger locked');
  });
});

describe('runDoctorHandsSupplyLever', () => {
  const doctorRx: OwedRx = { ...rx, actor: 'RUN-DOCTOR', door: 'run-doctor-hands-supply' };

  test('claims for idle hands and requests capacity from GUARDIAN when live hands are below target', () => {
    let claimCalls = 0;
    let requestCalls = 0;
    const lever = runDoctorHandsSupplyLever({
      table: () => ({
        at: '2026-12-30T00:01:00.000Z',
        stages: [{ id: 'hands', value: 2, target: 8, red: true, why: 'hands-stalled' }],
        requests: [{ stage: 'hands', kind: 'resource', to: 'GUARDIAN' }],
        aux: { hands_live: 4, idle_with_work_seats: ['HAND-01'] },
      }),
      claimFor: () => { claimCalls++; return { ok: true, why: 'claim-for CELL-1@HAND-01' }; },
      requestCapacity: (input) => {
        requestCalls++;
        expect(input.kpi).toBe('stage_throughput:hands');
        expect(input.symptom).toContain('Hands insufficient (2/8 · live 4)');
        return { ok: true, id: `tc:stage-capacity:request:resource:hands@${input.at}` };
      },
    });

    const res = lever(doctorRx, NOW);
    expect(res.ok).toBe(true);
    expect(res.why).toContain('claim-for CELL-1@HAND-01');
    expect(res.why).toContain('capacity-request tc:stage-capacity:request:resource:hands@2026-12-30T00:01:00.000Z -> GUARDIAN');
    expect(claimCalls).toBe(1);
    expect(requestCalls).toBe(1);
  });

  test('liveRunDoctorHandsPorts.requestCapacity writes idempotently to guardian rx.jsonl', () => {
    const root = mkdtempSync(join(tmpdir(), 'run-doctor-hands-'));
    temps.push(root);
    const ports = liveRunDoctorHandsPorts(root);
    const input = {
      rxId: doctorRx.id,
      at: '2026-12-30T00:01:00.000Z',
      kpi: doctorRx.kpi,
      symptom: 'Hands insufficient (2/8 · live 4)',
      due: doctorRx.due,
      verify: doctorRx.verify,
      now: NOW,
    };
    expect(ports.requestCapacity(input).ok).toBe(true);
    expect(ports.requestCapacity(input).ok).toBe(true);
    const rows = readRx(rxPath(root, 'guardian', {}, loadElanLedgerPolicy()));
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({
      id: 'tc:stage-capacity:request:resource:hands@2026-12-30T00:01:00.000Z',
      actor: 'GUARDIAN',
      kpi: 'stage_throughput:hands',
    });
  });
});
