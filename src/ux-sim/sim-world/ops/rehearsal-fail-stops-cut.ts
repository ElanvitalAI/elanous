// REHEARSAL-FAIL-STOPS-CUT — A leak in the rehearsal holds the real cut and names the step; a rehearsal fault warns and does not hold.
// Drives the real release-graph executor (createRehearsal · tickRelease) against fake step devices in ctx.universeRoot.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createRehearsal, createRun, loadRun, markDone, readLedger, rehearsalWaiverPath, tickRelease,
  type ExecDeps, type StepDef,
} from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LEAK_VERSION = '0.4.25';
const FAULT_VERSION = '0.4.26';
const HEALED_VERSION = '0.4.27';
const CLOCK = {
  rehearsalAt: '2026-12-20T13:00:00.000Z',
  cutAt: '2026-12-20T19:00:00.000Z',
  publishAt: '2026-12-20T21:00:00.000Z',
};
const LEAK_LOG = 'public export leak check — 2 hits\n';
const FAULT_LOG = 'Could not resolve host: rehearsal runner\n';

function plan(root: string) {
  return { seatState: root, repo: root, instanceRoot: root, pregateHosts: ['sim-host'], railHqHost: null as string | null, cli: 'elanous' };
}

/** One live tick loop. Each step's device writes its rc and log, then the real executor classifies it. */
async function drive(root: string, key: string, exits: Record<string, number>, logs: Record<string, string>, from: string, minutes: number): Promise<void> {
  let now = new Date(from);
  let pid = 1000;
  const deps: ExecDeps = {
    now: () => now, stateRoot: root, mode: () => 'live', planOptions: plan(root),
    detect: async () => null,
    probes: {
      now: () => now, watch: async () => null, mtimeMs: () => null,
      readJson: (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } },
      readLines: () => [],
      cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
      publishedVersions: async () => [], installedVersion: async () => null,
    },
    start: (step: StepDef, _cmd, logPath, rcPath) => {
      writeFileSync(logPath, logs[step.id] ?? `device ${step.id}\n`);
      writeFileSync(rcPath, `${exits[step.id] ?? 0}\n`);
      return ++pid;
    },
    alive: () => false,
    post: () => 'sim-card',
  };
  for (let m = 0; m < minutes; m += 1) {
    await tickRelease(key, deps);
    now = new Date(now.getTime() + 60_000);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REHEARSAL-FAIL-STOPS-CUT',
  title: 'A leak in the rehearsal holds the real cut and names the step; a rehearsal fault warns and does not hold',
  async run(ctx) {
    const root = ctx.universeRoot;
    mkdirSync(root, { recursive: true });

    // 1. A leak in the rehearsal cut (the public export leak check, 2 hits) is a product failure of step `cut`.
    const leakRoot = join(root, 'leak');
    mkdirSync(leakRoot, { recursive: true });
    createRehearsal(leakRoot, { version: LEAK_VERSION, clock: CLOCK }, new Date(CLOCK.rehearsalAt), plan(leakRoot));
    await drive(leakRoot, `${LEAK_VERSION}-rehearsal`, { cut: 1 }, { cut: LEAK_LOG }, CLOCK.rehearsalAt, 30);
    const leakLedger = readLedger(leakRoot, `${LEAK_VERSION}-rehearsal`);
    const leakRow = leakLedger.find(row => row.kind === 'rehearsal-receipt');
    const leakFile = typeof leakRow?.path === 'string' ? leakRow.path : '';
    const leakBody = JSON.parse(readFileSync(leakFile, 'utf8')) as { ok: boolean; productFailures: string[]; rehearsalFaults: string[] };
    ctx.recorder.event('rehearsal.leak-receipt', { ok: leakBody.ok, productFailures: leakBody.productFailures, rehearsalFaults: leakBody.rehearsalFaults });
    if (leakBody.ok !== false || leakBody.productFailures.join(',') !== 'cut' || leakBody.rehearsalFaults.length !== 0) {
      return simWorldFailure(`leak receipt ok=${leakBody.ok} product=${leakBody.productFailures.join(',')} rehearsal=${leakBody.rehearsalFaults.join(',')}`, 'leak receipt did not name cut as a product failure');
    }

    // 2. The real cut reads that receipt and holds, naming the step.
    createRun(leakRoot, { version: LEAK_VERSION, quick: true, clock: CLOCK, notesFile: join(leakRoot, 'notes.md'), prepDir: join(leakRoot, 'prep') }, new Date(CLOCK.cutAt), plan(leakRoot));
    const started: string[] = [];
    let cutNow = new Date(CLOCK.cutAt);
    const cutDeps: ExecDeps = {
      now: () => cutNow, stateRoot: leakRoot, mode: () => 'live', planOptions: plan(leakRoot),
      detect: async () => null,
      probes: {
        now: () => cutNow, watch: async () => null, mtimeMs: () => null,
        readJson: (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } },
        readLines: () => [],
        cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
        publishedVersions: async () => [], installedVersion: async () => null,
      },
      start: (step, _cmd, logPath, rcPath) => { started.push(step.id); writeFileSync(logPath, 'ok\n'); writeFileSync(rcPath, '0\n'); return 7; },
      alive: () => false,
      post: () => 'sim-card',
    };
    for (let m = 0; m < 5; m += 1) { await tickRelease(LEAK_VERSION, cutDeps); cutNow = new Date(cutNow.getTime() + 60_000); }
    const held = loadRun(leakRoot, LEAK_VERSION)!;
    const holdReason = held.hardStop?.reason ?? '';
    ctx.recorder.event('rehearsal.cut-held', { step: held.hardStop?.step ?? null, reason: holdReason, cutStarted: started.includes('cut') });
    if (held.hardStop?.step !== 'cut' || !holdReason.includes('cut') || started.includes('cut')) {
      return simWorldFailure(`held step=${held.hardStop?.step ?? 'none'} reason=${holdReason} started=${started.join(',')}`, 'a leak did not hold the real cut');
    }

    // 3. A signed waiver releases the hold and the cut runs.
    writeFileSync(rehearsalWaiverPath(LEAK_VERSION, leakRoot), 'signed-waiver REL public export leak accepted for this cut\n');
    markDone(leakRoot, LEAK_VERSION, 'cut', 'REL', 'signed-waiver REL public export leak accepted for this cut', cutNow, plan(leakRoot));
    const released = loadRun(leakRoot, LEAK_VERSION)!;
    ctx.recorder.event('rehearsal.waiver', { hardStop: released.hardStop ?? null });
    if (released.hardStop) {
      return simWorldFailure(`waiver left hardStop ${released.hardStop.reason}`, 'a signed waiver did not release the hold');
    }

    // 4. A fault of the rehearsal mechanism (the runner cannot resolve its host) warns and does not hold the real cut.
    const faultRoot = join(root, 'fault');
    mkdirSync(faultRoot, { recursive: true });
    createRehearsal(faultRoot, { version: FAULT_VERSION, clock: CLOCK }, new Date(CLOCK.rehearsalAt), plan(faultRoot));
    await drive(faultRoot, `${FAULT_VERSION}-rehearsal`, { pregate: 1 }, { pregate: FAULT_LOG }, CLOCK.rehearsalAt, 30);
    const faultLedger = readLedger(faultRoot, `${FAULT_VERSION}-rehearsal`);
    const faultFile = faultLedger.find(row => row.kind === 'rehearsal-receipt')?.path;
    const faultBody = JSON.parse(readFileSync(String(faultFile), 'utf8')) as { ok: boolean; productFailures: string[]; rehearsalFaults: string[] };
    ctx.recorder.event('rehearsal.fault-receipt', { ok: faultBody.ok, productFailures: faultBody.productFailures, rehearsalFaults: faultBody.rehearsalFaults });
    if (faultBody.ok !== false || faultBody.rehearsalFaults.join(',') !== 'pregate' || faultBody.productFailures.length !== 0) {
      return simWorldFailure(`fault receipt product=${faultBody.productFailures.join(',')} rehearsal=${faultBody.rehearsalFaults.join(',')}`, 'a rehearsal fault was not named as a rehearsal fault');
    }
    createRun(faultRoot, { version: FAULT_VERSION, quick: true, clock: CLOCK, notesFile: join(faultRoot, 'notes.md'), prepDir: join(faultRoot, 'prep') }, new Date(CLOCK.cutAt), plan(faultRoot));
    const faultStarted: string[] = [];
    let faultNow = new Date(CLOCK.cutAt);
    const faultDeps: ExecDeps = {
      ...cutDeps,
      now: () => faultNow, stateRoot: faultRoot, planOptions: plan(faultRoot),
      start: (step, _cmd, logPath, rcPath) => { faultStarted.push(step.id); writeFileSync(logPath, 'ok\n'); writeFileSync(rcPath, '0\n'); return 9; },
    };
    for (let m = 0; m < 5; m += 1) { await tickRelease(FAULT_VERSION, faultDeps); faultNow = new Date(faultNow.getTime() + 60_000); }
    const warned = loadRun(faultRoot, FAULT_VERSION)!;
    const warning = (warned.steps.cut?.warnings ?? []).join(' | ');
    ctx.recorder.event('rehearsal.cut-warned', { hardStop: warned.hardStop ?? null, warning, cutStarted: faultStarted.includes('cut') });
    if (warned.hardStop !== null || !faultStarted.includes('cut') || !warning.includes('pregate')) {
      return simWorldFailure(`fault cut hardStop=${warned.hardStop?.reason ?? 'none'} started=${faultStarted.join(',')} warning=${warning}`, 'a rehearsal fault held the real cut or did not warn');
    }

    // 5. A transient network failure that step-heal retries and exits 0 leaves no product failure and does not hold the real cut.
    const healedRoot = join(root, 'healed');
    mkdirSync(healedRoot, { recursive: true });
    createRehearsal(healedRoot, { version: HEALED_VERSION, clock: CLOCK }, new Date(CLOCK.rehearsalAt), plan(healedRoot));
    let healedAttempts = 0;
    let healedNow = new Date(CLOCK.rehearsalAt);
    let healedPid = 2000;
    const healedRehearsalDeps: ExecDeps = {
      now: () => healedNow, stateRoot: healedRoot, mode: () => 'live', planOptions: plan(healedRoot),
      detect: async () => null,
      probes: cutDeps.probes,
      start: (step: StepDef, _cmd, logPath, rcPath) => {
        if (step.id === 'pregate' && healedAttempts++ === 0) {
          writeFileSync(logPath, FAULT_LOG);
          writeFileSync(rcPath, '1\n');
        } else {
          writeFileSync(logPath, `device ${step.id}\n`);
          writeFileSync(rcPath, '0\n');
        }
        return ++healedPid;
      },
      alive: () => false,
      post: () => 'sim-card',
    };
    for (let m = 0; m < 30; m += 1) {
      await tickRelease(`${HEALED_VERSION}-rehearsal`, healedRehearsalDeps);
      healedNow = new Date(healedNow.getTime() + 60_000);
    }
    const healedLedger = readLedger(healedRoot, `${HEALED_VERSION}-rehearsal`);
    const healedFile = healedLedger.find(row => row.kind === 'rehearsal-receipt')?.path;
    const healedBody = JSON.parse(readFileSync(String(healedFile), 'utf8')) as { productFailures: string[]; rehearsalFaults: string[] };
    ctx.recorder.event('rehearsal.healed-receipt', { productFailures: healedBody.productFailures, rehearsalFaults: healedBody.rehearsalFaults });
    if (healedBody.productFailures.length !== 0 || healedBody.rehearsalFaults.length !== 0) {
      return simWorldFailure(`healed receipt product=${healedBody.productFailures.join(',')} rehearsal=${healedBody.rehearsalFaults.join(',')}`, 'a step-healed rehearsal step was classified as a failure');
    }
    createRun(healedRoot, { version: HEALED_VERSION, quick: true, clock: CLOCK, notesFile: join(healedRoot, 'notes.md'), prepDir: join(healedRoot, 'prep') }, new Date(CLOCK.cutAt), plan(healedRoot));
    const healedCutStarted: string[] = [];
    let healedCutNow = new Date(CLOCK.cutAt);
    const healedCutDeps: ExecDeps = {
      ...cutDeps,
      now: () => healedCutNow, stateRoot: healedRoot, planOptions: plan(healedRoot),
      start: (step, _cmd, logPath, rcPath) => { healedCutStarted.push(step.id); writeFileSync(logPath, 'ok\n'); writeFileSync(rcPath, '0\n'); return 11; },
    };
    for (let m = 0; m < 5; m += 1) { await tickRelease(HEALED_VERSION, healedCutDeps); healedCutNow = new Date(healedCutNow.getTime() + 60_000); }
    const healedCut = loadRun(healedRoot, HEALED_VERSION)!;
    ctx.recorder.event('rehearsal.healed-cut', { hardStop: healedCut.hardStop ?? null, cutStarted: healedCutStarted.includes('cut') });
    if (healedCut.hardStop !== null || !healedCutStarted.includes('cut')) {
      return simWorldFailure(`healed cut hardStop=${healedCut.hardStop?.reason ?? 'none'} started=${healedCutStarted.join(',')}`, 'a step-healed rehearsal stopped the real cut');
    }
    return { ok: true };
  },
}];
