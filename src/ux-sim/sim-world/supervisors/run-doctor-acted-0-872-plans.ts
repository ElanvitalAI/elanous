// RUN-DOCTOR-ACTED-0-872-PLANS — 872 rule plans must not set the act door's hourly cap.
// Exercises the real repairQueue(root, deps).select() + run() entry point with 872 infra RED
// plans, checking the acts ledger on both the initial call and a same-hour re-invocation, plus a
// missing-ceiling authority policy and a separate organ door without a ceiling.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actDoorHourCap } from '../../../kit/elan-organ/act-door-cap.js';
import { actsPath, loadActDoors, readActs, runActDoor } from '../../../kit/elan-organ/act-doors.js';
import { repairQueue, type DoctorDesk } from '../../../kit/elan-organ/run-repair.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { BodyCtx, Subject } from '../../../loop-agent/runtime.js';
import type { Diagnosis, RedGate, RetryRow, RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'RUN-DOCTOR-ACTED-0-872-PLANS';
const QUEUE = 872;
const DOOR = 'run-retry-other-host';

function shippedCeiling(): number {
  const text = readFileSync(join(import.meta.dir, '../../../../graphs/policies/coordinator-authority.yaml'), 'utf8');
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
    const pr = 50000 + i;
    const head = (0x872000 + i).toString(16).padStart(12, '0') + '0'.repeat(28);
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

async function run({ recorder }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const door = loadActDoors('run-doctor').find(d => d.id === DOOR);
  const ceiling = shippedCeiling();
  if (!door || door.ceiling !== ceiling) {
    return { ok: false, reason: 'shipped retry door ceiling is not the policy number', diff: JSON.stringify({ door, ceiling }) };
  }
  const cap = actDoorHourCap(door);
  const t0 = Date.parse('2026-12-20T19:10:00Z');
  const root = mkdtempSync(join(tmpdir(), 'run-doctor-872-'));
  const bareRoot = mkdtempSync(join(tmpdir(), 'run-doctor-872-bare-'));
  const otherRoot = mkdtempSync(join(tmpdir(), 'run-doctor-872-other-'));
  try {
    // 1. Real repairQueue first execution with 872 plans on shipped ceiling (40).
    const fx = build872Fixture(root, t0);
    const rq = repairQueue(root, fx.deps);
    const ctx0 = fx.makeCtx(t0);
    const admitted1 = rq.select(ctx0, fx.subjects, [], fx.reds, fx.diagnose, new Map(), new Map(), 24 * 3600_000, [], () => false);
    for (const p of admitted1) rq.run(p.action, p.target, ctx0);
    const afterFirst = readActs(actsPath(root, 'run-doctor')).filter(r => r.ok);

    // 2. Same-hour re-invocation (+5 min): must not reopen a full hour.
    const ctx1 = fx.makeCtx(t0 + 5 * 60_000);
    const admitted2 = rq.select(ctx1, fx.subjects, [], fx.reds, fx.diagnose, new Map(), new Map(), 24 * 3600_000, [], () => false);
    for (const p of admitted2) rq.run(p.action, p.target, ctx1);
    const afterSecond = readActs(actsPath(root, 'run-doctor')).filter(r => r.ok);

    // 3. Missing ceiling (per_hour_max only) through real repairQueue: must keep perHourMax, never close to 0.
    const bareAuth = join(bareRoot, 'authority.yaml');
    writeFileSync(bareAuth, [
      'organs:',
      '  run-doctor:',
      '    decisions:',
      `      run-retry-other-host: { mode: act, owner: RUN-DOCTOR, door: 'gate desk submit', per_hour_max: ${ceiling}, undo: 'cancel', verify: 'stalled_items_over_10m <= 0' }`,
      '',
    ].join('\n'));
    const bareFx = build872Fixture(bareRoot, t0, bareAuth);
    const bareRq = repairQueue(bareRoot, bareFx.deps);
    const bareCtx = bareFx.makeCtx(t0);
    const bareAdmitted = bareRq.select(bareCtx, bareFx.subjects, [], bareFx.reds, bareFx.diagnose, new Map(), new Map(), 24 * 3600_000, [], () => false);
    for (const p of bareAdmitted) bareRq.run(p.action, p.target, bareCtx);
    const bareRows = readActs(actsPath(bareRoot, 'run-doctor')).filter(r => r.ok);

    // 4. Another organ's door without ceiling must still run up to its perHourMax.
    const tcDoor = loadActDoors('TRAIN-MANAGER', undefined, 'tc').find(d => d.id === 'land-order-pin');
    if (!tcDoor || tcDoor.ceiling !== undefined) {
      return { ok: false, reason: 'tc land-order-pin door missing or unexpectedly has ceiling', diff: JSON.stringify(tcDoor) };
    }
    const tcItems = Array.from({ length: 10 }, (_, i) => ({ id: `pin-${i}`, version: 'v1', why: 'lane pin' }));
    const tcActed = runActDoor({
      stateRoot: otherRoot, organ: 'tc', door: tcDoor, now: new Date(t0), items: tcItems,
      port: { run: () => true },
    });

    recorder.event('door', {
      ceiling, cap,
      admitted1: admitted1.length, afterFirst: afterFirst.length,
      admitted2: admitted2.length, afterSecond: afterSecond.length,
      bareAdmitted: bareAdmitted.length, bareRows: bareRows.length,
      tcPerHourMax: tcDoor.perHourMax, tcActed: tcActed.acted.length,
    });

    if (admitted1.length !== cap || afterFirst.length !== cap || cap !== ceiling) {
      return { ok: false, reason: 'first repairQueue run did not stop at policy ceiling', diff: JSON.stringify({ cap, admitted1: admitted1.length, afterFirst: afterFirst.length }) };
    }
    if (admitted2.length !== 0 || afterSecond.length !== cap) {
      return { ok: false, reason: 'same-hour repairQueue re-invocation reopened the hour', diff: JSON.stringify({ admitted2: admitted2.length, afterSecond: afterSecond.length }) };
    }
    if (bareAdmitted.length !== ceiling || bareRows.length !== ceiling) {
      return { ok: false, reason: 'missing ceiling closed the door or ignored perHourMax in repairQueue', diff: JSON.stringify({ bareAdmitted: bareAdmitted.length, bareRows: bareRows.length }) };
    }
    if (tcActed.acted.length !== tcDoor.perHourMax) {
      return { ok: false, reason: 'other organ door without ceiling did not run perHourMax', diff: JSON.stringify({ expected: tcDoor.perHourMax, actual: tcActed.acted.length }) };
    }
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bareRoot, { recursive: true, force: true });
    rmSync(otherRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: '872 plans do not set the run-doctor act door hourly cap',
  run,
}];
