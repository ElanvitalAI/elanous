// RUN-DOCTOR-ACTED-0-872-PLANS — a waiting queue must not raise or close the act door's hourly cap.
// Exercises the real repairQueue(root, deps).select() + run() path with 872 plans, verifying:
//   1. First execution stops at the shipped ceiling (40) in the acts ledger.
//   2. Same-hour re-invocation admits 0 and keeps the ledger at 40 (never reopens a full hour).
//   3. Missing ceiling (per_hour_max only) executes perHourMax (40) through repairQueue, never 0.
//   4. Other organ doors without ceiling execute at their perHourMax via runActDoor (no ELANOUS_REPAIR_OFF leakage).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/heal-fix-auditor-organ-run-doctor-ineffective-kpi-2612292317.js';
import { actDoorHourCap, actDoorRoom } from './act-door-cap.js';
import { actsPath, loadActDoors, readActs, runActDoor } from './act-doors.js';
import { repairQueue, type DoctorDesk } from './run-repair.js';
import { fileDeskStore } from '../gate-desk/index.js';
import { loadJobKinds } from '../gate-desk/live.js';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import type { BodyCtx, Subject } from '../../loop-agent/runtime.js';
import type { Diagnosis, RedGate, RetryRow, RunDoctorDeps } from '../../loop-agent/bodies/run-doctor.js';

test('fair retry scene returns a promise and preserves the waiting failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fair-retry-scene-'));
  try {
    const result = simWorldScenarios[1].run({ universeRoot: root, recorder: { event() {} } } as never);
    expect(result).toBeInstanceOf(Promise);
    expect(await result).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const QUEUE = 872;
const T0 = Date.parse('2026-12-20T19:10:00Z');

function shippedCeiling(): number {
  const text = readFileSync(join(import.meta.dir, '../../../graphs/policies/coordinator-authority.yaml'), 'utf8');
  const line = text.split('\n').find(l => l.includes('run-retry-other-host:'));
  const ceiling = Number(/per_hour_ceiling:\s*(\d+)/u.exec(line ?? '')?.[1]);
  if (!line || !Number.isFinite(ceiling)) throw new Error('shipped retry ceiling missing');
  return ceiling;
}

function build872Fixture(root: string, nowMs: number, authority?: string) {
  const store = fileDeskStore(join(root, 'desk'));
  const kinds = loadJobKinds();
  const subjects: Subject[] = [];
  const reds = new Map<string, RedGate>();
  const prs: DoctorDesk['prs'][number][] = [];
  for (let i = 0; i < QUEUE; i++) {
    const pr = 60000 + i;
    const head = (0x972000 + i).toString(16).padStart(12, '0') + '0'.repeat(28);
    const id = `${pr}-${head.slice(0, 12)}-msb1`;
    subjects.push({ id, kind: 'red', summary: `#${pr}` });
    reds.set(id, {
      id, pr, head, host: 'msb1', at: nowMs - 60_000,
      stage: 'changed-tsc', exit: 124, failure: 'changed-tsc_RED', mode: 'light', focused: ['src/a.test.ts'],
    });
    prs.push({ number: pr, headRefOid: head, files: [{ path: 'src/a.ts' }] });
  }
  const retries: RetryRow[] = [];
  const deps: RunDoctorDeps = {
    desk: () => ({ store, kinds, prs, authority }),
    redGates: () => [...reds.values()],
    greens: () => new Map(),
    failedRuns: () => [],
    hosts: () => ['msb1', 'minim5'],
    inflight: () => false,
    diagnoses: () => [],
    writeDiagnosis: () => {},
    recordRunVisit: () => {},
    retries: () => retries.map(r => ({ ...r })),
    retry: () => ({ ok: true, line: 'ok' }),
    recordRetry: r => { retries.push(r); },
  };
  const diagnose = (): Diagnosis => ({ kind: 'infra', cls: 'changed-tsc@msb1', rx: 'retry-other-host' });
  const card = loadCard('run-doctor');
  const state = fileAgentMemory(root, card.id, card.supervisor).readState();
  const makeCtx = (atMs: number): BodyCtx => ({ now: new Date(atMs), card, state, recall: null, level: 'L1' });
  return { subjects, reds, deps, diagnose, makeCtx };
}

describe('RUN-DOCTOR-ACTED-0-872-PLANS', () => {
  test('an in-flight PR does not take a slot from another retry', () => {
    const root = mkdtempSync(join(tmpdir(), 'rq-waiting-'));
    try {
      const fx = build872Fixture(root, T0);
      const first = fx.reds.values().next().value!;
      fx.deps.inflight = head => head === first.head.slice(0, 12);
      const queue = repairQueue(root, fx.deps);
      const ctx = fx.makeCtx(T0);
      const selected = queue.select(ctx, fx.subjects, [], fx.reds, fx.diagnose, new Map(), new Map(), 24 * 3600_000, [], () => false);
      expect(selected[0]?.target).toBe(fx.subjects[1]!.id);
      expect(queue.run(selected[0]!.action, selected[0]!.target, ctx).ok).toBe(true);
      expect(JSON.parse(ctx.state.marks!['doctor:queue'] as string).some((p: { target: string }) => p.target === fx.subjects[0]!.id)).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('real repairQueue caps 872 plans on initial + same-hour calls and preserves missing-ceiling floor', () => {
    const ceiling = shippedCeiling();
    expect(ceiling).toBe(40);
    expect(actDoorHourCap({ perHourMax: 1, ceiling })).toBe(ceiling);
    expect(actDoorRoom(ceiling, ceiling, 0)).toBe(0);

    const root = mkdtempSync(join(tmpdir(), 'rq-872-'));
    const bareRoot = mkdtempSync(join(tmpdir(), 'rq-872-bare-'));
    try {
      const fx = build872Fixture(root, T0);
      const rq = repairQueue(root, fx.deps);
      const ctx0 = fx.makeCtx(T0);
      const admitted1 = rq.select(ctx0, fx.subjects, [], fx.reds, fx.diagnose, new Map(), new Map(), 24 * 3600_000, [], () => false);
      expect(admitted1.length).toBe(ceiling);
      for (const p of admitted1) {
        const res = rq.run(p.action, p.target, ctx0);
        expect(res.ok).toBe(true);
      }
      expect(readActs(actsPath(root, 'run-doctor')).filter(r => r.ok).length).toBe(ceiling);

      // Same-hour re-invocation must not reopen a full hour.
      const ctx1 = fx.makeCtx(T0 + 5 * 60_000);
      const admitted2 = rq.select(ctx1, fx.subjects, [], fx.reds, fx.diagnose, new Map(), new Map(), 24 * 3600_000, [], () => false);
      expect(admitted2.length).toBe(0);
      expect(readActs(actsPath(root, 'run-doctor')).filter(r => r.ok).length).toBe(ceiling);

      // Missing ceiling (per_hour_max only): reverting run-repair.ts select()/run() closes this to 0.
      const bareAuth = join(bareRoot, 'authority.yaml');
      writeFileSync(bareAuth, [
        'organs:',
        '  run-doctor:',
        '    decisions:',
        `      run-retry-other-host: { mode: act, owner: RUN-DOCTOR, door: 'gate desk submit', per_hour_max: ${ceiling}, undo: 'cancel', verify: 'stalled_items_over_10m <= 0' }`,
        '',
      ].join('\n'));
      const bareFx = build872Fixture(bareRoot, T0, bareAuth);
      const bareRq = repairQueue(bareRoot, bareFx.deps);
      const bareCtx = bareFx.makeCtx(T0);
      const bareAdmitted = bareRq.select(bareCtx, bareFx.subjects, [], bareFx.reds, bareFx.diagnose, new Map(), new Map(), 24 * 3600_000, [], () => false);
      expect(bareAdmitted.length).toBe(ceiling);
      for (const p of bareAdmitted) {
        const res = bareRq.run(p.action, p.target, bareCtx);
        expect(res.ok).toBe(true);
      }
      expect(readActs(actsPath(bareRoot, 'run-doctor')).filter(r => r.ok).length).toBe(ceiling);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(bareRoot, { recursive: true, force: true });
    }
  });

  test('other organ doors without ceiling run up to perHourMax even when ELANOUS_REPAIR_OFF=1 is set', () => {
    const tcDoor = loadActDoors('TRAIN-MANAGER', undefined, 'tc').find(d => d.id === 'land-order-pin');
    expect(tcDoor).toBeDefined();
    expect(tcDoor!.ceiling).toBeUndefined();
    expect(tcDoor!.perHourMax).toBe(4);

    const root = mkdtempSync(join(tmpdir(), 'other-organ-door-'));
    const prev = process.env.ELANOUS_REPAIR_OFF;
    process.env.ELANOUS_REPAIR_OFF = '1';
    try {
      const items = Array.from({ length: 10 }, (_, i) => ({ id: `pin-${i}`, version: 'v1', why: 'lane pin' }));
      const r = runActDoor({
        stateRoot: root, organ: 'tc', door: tcDoor!, now: new Date(T0), items,
        port: { run: () => true },
      });
      expect(r.acted.length).toBe(tcDoor!.perHourMax);
      expect(readActs(actsPath(root, 'tc')).filter(row => row.ok).length).toBe(tcDoor!.perHourMax);
    } finally {
      if (prev === undefined) delete process.env.ELANOUS_REPAIR_OFF;
      else process.env.ELANOUS_REPAIR_OFF = prev;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
