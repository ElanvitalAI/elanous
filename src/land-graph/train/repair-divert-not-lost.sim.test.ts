// REPAIR-LANE-DIVERT-NOT-LOST (0.4.9 P0) — regression & synthetic end-to-end scene:
//   1. `train.stale-divert(why=conflict)` keeps the car in `hq-lane.queue` as `parked: repair-lane head=<sha>` instead of deleting it.
//   2. Immune antigen: `repair-wake` pending > 0 while `repair-lane.jsonl` is silent for policy `stall_after_min` raises 1 alert & kicks trigger reap tick.
//   3. Trigger registry: a `running` fire whose run ledger is `done` is collected on the next beat and unblocks new firings.
//   4. When the repair lane resumes: `repaired` replaces `parked: repair-lane` with the new head so the car re-boards & lands; `unrepairable` records its reason.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLandTrain, type TrainPorts } from './body.js';
import { parseLandTrainPolicy, type Car } from './plan.js';
import { fileQueueStore, isRepairParkedNote, landTrainQueuePath, pickTrain, repairParkedHead, serveQueue, type QueueLine } from './queue.js';
import { repairRun } from '../repair-run.js';
import { appendRepairRow, loadRepairPolicy, noteRepairWake, readRepairRows } from '../../kit/smart-merge/repair-lane.js';
import { readCases } from '../../kit/case-ledger/index.js';
import { patrolRepairLaneStallAndTick } from '../../kit/immune/repair-stall.js';
import { claimLaunch } from '../../loops/trigger-launch.js';
import { listFires } from '../../loops/trigger-ledger-read.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, triggerDeclDefaults, type TriggerDecl, type TriggerTickDeps } from '../../loops/trigger-registry.js';
import type { ConditionProbes } from '../../loops/trigger-conditions.js';

const mins = (n: number): number => n * 60_000; // 출처: SI unit ms per minute
const T0 = Date.parse('2026-12-08T10:20:00.000Z');
const TRAIN_POLICY = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
const REPAIR_POLICY = loadRepairPolicy()!;
const PACKAGE_ROOT = join(import.meta.dir, '../../..');
const OLD_HEAD = 'a'.repeat(40);
const NEW_HEAD = 'b'.repeat(40);
const UNREP_HEAD = 'c'.repeat(40);
const RETRY_HEAD = 'd'.repeat(40);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function writeDoneRunLedger(stateRoot: string, graphId: string, runId: string, at: string): void {
  const dir = join(stateRoot, 'graph-runs', graphId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${runId}.json`), JSON.stringify({
    runId,
    graphId,
    status: 'done',
    startedAt: at,
    endedAt: at,
    executed: 1,
    path: ['repair', 'done'],
    nodes: [{ nodeId: 'repair', status: 'done', executed: true }],
  }));
}

function makeTriggerDecl(graphId: string, cron?: string): TriggerDecl {
  const def = triggerDeclDefaults();
  return {
    ...def,
    graphId,
    file: join(import.meta.dir, '../../../graphs/landing/landing-heal.yaml'),
    owner: 'TC',
    goal: { kind: 'file-mtime', path: '{stateRoot}/land-graph/repair-lane.json' },
    staleAfterMin: 60,
    ...(cron ? { cron } : {
      condition: {
        predicate: { kind: 'state-changed', parts: [{ file: '{stateRoot}/land-graph/repair-wake.json' }] },
        cooldownMin: 1,
        maxWaitMin: 1440,
        onMaxWait: 'fire',
      },
    }),
  };
}

describe('REPAIR-LANE-DIVERT-NOT-LOST', () => {
  test('diverted car stays in hq-lane.queue as parked: repair-lane, stall alerts once & reaps stuck trigger, repair resume returns new head to land', async () => {
    const root = mkdtempSync(join(tmpdir(), 'repair-divert-sim-'));
    dirs.push(root);
    const queueFile = landTrainQueuePath(root);
    mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
    writeFileSync(queueFile, `44290|p0 · receipt=44290-${OLD_HEAD.slice(0, 12)}-h1\n44291|head=${OLD_HEAD}\n`);
    const q = fileQueueStore(queueFile);
    let clock = T0;
    let wakeAt = T0;
    const heads = new Map<number, string>([[44290, OLD_HEAD], [44291, OLD_HEAD]]);
    const landed: number[] = [];
    const trainLedger: Record<string, unknown>[] = [];
    // Initial prior repair-lane activity at T0 so silence is measured cleanly from the stall point.
    appendRepairRow(root, { at: new Date(clock).toISOString(), pr: 44000, head: RETRY_HEAD, result: 'up-to-date', why: 'baseline prior tick' });

    // Step 1: train freshness divert (why=conflict) MUST NOT drop PR #44290 from hq-lane.queue.
    const serveQueueMem = {
      read: () => q.read(),
      take: (prs: readonly number[]) => {
        q.transact(before => before.split('\n').filter(l => l.trim() && !prs.includes(Number(l.split('|')[0]))).join('\n') + '\n');
      },
      requeue: (lines: readonly QueueLine[]) => {
        const text = lines.map(l => `${l.pr}|${l.note}`).join('\n');
        q.transact(before => (text ? `${text}\n${before}` : before));
      },
    };
    let picksAfterDivert = 0;
    await serveQueue({
      queue: serveQueueMem,
      resolve: async (prs) => ({
        cars: prs.map(pr => ({ pr, head: heads.get(pr)!, files: [`src/${pr}.ts`], changedLines: 5, priorRefusals: 0, receipt: 'GREEN' }) as Car),
        skipped: [],
      }),
      runTrain: async (cars) => runLandTrain(cars, {
        now: () => clock,
        main: async () => 'm'.repeat(40),
        ledger: row => trainLedger.push(row),
        predictor: () => ({ cars: {}, paths: {} }),
        build: async (main, bundle) => ({ commit: `merge-${main.slice(0, 6)}`, merged: [...bundle], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'ok' }),
        land: async (c) => { landed.push(c.pr); return { landed: true, detail: 'landed' }; },
        freshness: {
          async inspect(car) { return { base: '0'.repeat(40), behind: 3, ageH: 1, conflict: car.pr === 44290 }; },
          async pretsc() { return { verdict: 'green', detail: 'ok' }; },
          divert(row) {
            wakeAt = row.departedAt ?? clock;
            noteRepairWake(root, { at: new Date(wakeAt).toISOString(), pr: row.pr, head: row.head, freshness: true });
          },
        },
      }, TRAIN_POLICY, { root: join(root, 'train-sim') }),
      ledger: row => trainLedger.push(row),
      wait: async () => { picksAfterDivert++; clock += mins(1); },
      now: () => clock,
      stop: () => landed.includes(44291) && picksAfterDivert >= 2,
    }, TRAIN_POLICY);

    expect(landed).toEqual([44291]);
    expect(trainLedger.some(r => r.event === 'train.stale-divert' && r.pr === 44290 && r.why === 'conflict')).toBe(true);
    const parkedLines = q.read();
    expect(parkedLines).toHaveLength(1);
    expect(parkedLines[0]!.pr).toBe(44290);
    expect(isRepairParkedNote(parkedLines[0]!.note)).toBe(true);
    expect(parkedLines[0]!.note).toContain(`parked: repair-lane head=${OLD_HEAD}`);
    expect(repairParkedHead(parkedLines[0]!.note)).toBe(OLD_HEAD);
    expect(parkedLines[0]!.note.startsWith('p0 ')).toBe(true);

    // Step 2: Seed stuck trigger registry (`running` fire while run ledger is already `done`).
    const db = openTriggerRegistry(root);
    const repairDecl = makeTriggerDecl('landing-repair');
    const stuckWindow = new Date(T0).toISOString();
    const stuckRunId = 'run-stuck-44290';
    let triggerLaunched = 0;
    try {
      registerTrigger(db, repairDecl, { now: new Date(T0 - mins(5)) });
      db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, run_id, updated_at, reason, cause)
        VALUES ('landing-repair', ?, 'live', 'running', 1, ?, ?, 'condition: wake', 'predicate')`)
        .run(stuckWindow, stuckRunId, new Date(T0).toISOString());
      claimLaunch(db, {
        runId: stuckRunId, graphId: 'landing-repair', window: stuckWindow, attempt: 1,
        launchKey: `landing-repair@${stuckWindow}#1`, graphPath: repairDecl.file, startedAt: new Date(T0).toISOString(),
        timeoutSec: 4200, inputJson: '{}',
      });
      writeDoneRunLedger(root, 'landing-repair', stuckRunId, new Date(T0 + 30_000).toISOString());
    } finally {
      db.close();
    }

    const alerts: Array<{ to: string; body: string; subject: string }> = [];
    const triggerDeps: TriggerTickDeps = {
      now: () => new Date(clock),
      vars: { stateRoot: root, seatState: root },
      probes: {
        now: () => new Date(clock),
        mtimeMs: (path: string) => { try { return statSync(path).mtimeMs; } catch { return null; } },
      } as unknown as ConditionProbes,
      runGraph: async () => { throw new Error('use launcher'); },
      postCard: async () => 'card-1',
      scheduleAction: async () => {},
      launcher: {
        // The launcher root is the pinned package root (versions/<sha>), not the state root: registerTrigger stores
        // the graph path relative to the package (`graphs/landing/…`) and launch resolves it against this root.
        root: PACKAGE_ROOT,
        timeouts: { defaultSec: 1200, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 4 },
        start: async () => { triggerLaunched++; return { pid: 99999, pidStartedAt: new Date(clock).toISOString() }; },
        // Simulate lingering / uncollected PID even after run ledger became `done`.
        alive: () => true,
        stop: () => 'SIGTERM',
      },
    };

    // Before N minutes (`stall_after_min` from policy), immune patrol emits 0 alerts and triggers no reap.
    clock = wakeAt + mins(44);
    const beforeN = await patrolRepairLaneStallAndTick({
      stateRoot: root, now: new Date(clock), by: 'GUARDIAN', alert: (to, body, subject) => alerts.push({ to, body, subject }), triggerDeps,
    });
    expect(beforeN.stalled).toBe(false);
    expect(alerts).toHaveLength(0);
    expect(triggerLaunched).toBe(0);

    // At 45 minutes of waiting and silence, the patrol alerts once and reaps the trigger.
    clock = wakeAt + mins(45);
    const atN = await patrolRepairLaneStallAndTick({
      stateRoot: root, now: new Date(clock), by: 'GUARDIAN', alert: (to, body, subject) => alerts.push({ to, body, subject }), triggerDeps,
    });
    expect(atN.stalled).toBe(true);
    expect(atN.alerted).toBe(true);
    expect(atN.reaped).toBe(true);
    expect(alerts).toHaveLength(1);
    expect(triggerLaunched).toBe(1);

    // Stuck `running` fire was reaped to `dispatched`, AND the pending wake triggered a fresh launch (`Attempt 2` window).
    const dbCheck = openTriggerRegistry(root);
    try {
      const fires = listFires(dbCheck, 'landing-repair');
      expect(fires.find(f => f.window === stuckWindow)?.status).toBe('dispatched');
      expect(fires.some(f => f.window !== stuckWindow && f.status === 'running')).toBe(true);
    } finally {
      dbCheck.close();
    }

    // Re-running patrol while still stalled emits NO duplicate alert (경보 1건).
    clock += mins(2);
    const repeat = await patrolRepairLaneStallAndTick({
      stateRoot: root, now: new Date(clock), by: 'GUARDIAN', alert: (to, body, subject) => alerts.push({ to, body, subject }), triggerDeps,
    });
    expect(repeat.stalled).toBe(true);
    expect(repeat.alerted).toBe(false);
    expect(alerts).toHaveLength(1);

    // Step 3: Repair lane resumes -> repairs #44290 (`OLD_HEAD` -> `NEW_HEAD`) and updates `hq-lane.queue`.
    await repairRun({
      stateRoot: root,
      now: new Date(clock),
      prs: [{ number: 44290, head: OLD_HEAD, base: 'main', draft: false, state: 'OPEN', title: 'p0 fix', author: 'dev', files: ['src/44290.ts'], headRef: 'dev/44290' }],
      policy: REPAIR_POLICY,
      incident: null,
      behind: () => 20,
      repair: async (t) => {
        heads.set(t.pr, NEW_HEAD);
        return { pr: t.pr, head: t.head, result: 'repaired', newHead: NEW_HEAD, why: 'merged main cleanly' };
      },
      post: () => {},
    });
    expect(readRepairRows(root).some(r => r.pr === 44290 && r.result === 'repaired' && r.newHead === NEW_HEAD)).toBe(true);

    const updatedLines = q.read();
    expect(updatedLines).toHaveLength(1);
    expect(updatedLines[0]!.pr).toBe(44290);
    expect(isRepairParkedNote(updatedLines[0]!.note)).toBe(false);
    expect(updatedLines[0]!.note).toContain(`head=${NEW_HEAD}`);
    expect(updatedLines[0]!.note.startsWith('p0 ')).toBe(true);

    // Next patrol resolves the stall case cleanly once repair-lane resumed.
    clock += mins(1);
    const afterResume = await patrolRepairLaneStallAndTick({
      stateRoot: root, now: new Date(clock), by: 'GUARDIAN', alert: (to, body, subject) => alerts.push({ to, body, subject }), triggerDeps,
    });
    expect(afterResume.stalled).toBe(false);
    expect(readCases(root, 'immune-repair-lane').every(c => c.state === 'resolved')).toBe(true);

    // Step 4: Next train boards PR #44290 with NEW_HEAD and lands it cleanly.
    const finalLandedHeads: string[] = [];
    await serveQueue({
      queue: serveQueueMem,
      resolve: async (prs) => ({
        cars: prs.map(pr => ({ pr, head: heads.get(pr)!, files: [`src/${pr}.ts`], changedLines: 5, priorRefusals: 0, receipt: 'GREEN' }) as Car),
        skipped: [],
      }),
      runTrain: async (cars) => runLandTrain(cars, {
        now: () => clock,
        main: async () => 'm'.repeat(40),
        ledger: row => trainLedger.push(row),
        predictor: () => ({ cars: {}, paths: {} }),
        build: async (main, bundle) => ({ commit: `merge-${main.slice(0, 6)}`, merged: [...bundle], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'ok' }),
        land: async (c) => { finalLandedHeads.push(c.head); landed.push(c.pr); return { landed: true, detail: 'landed' }; },
      }, TRAIN_POLICY, { root: join(root, 'train-sim-2') }),
      ledger: row => trainLedger.push(row),
      wait: async () => { clock += mins(1); },
      now: () => clock,
      stop: () => landed.includes(44290),
    }, TRAIN_POLICY);

    expect(finalLandedHeads).toEqual([NEW_HEAD]);
    expect(q.read()).toEqual([]);
  });

  test('unrepairable outcome updates the parked queue line with the reason and keeps pickTrain from boarding it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'repair-unrep-'));
    dirs.push(root);
    const queueFile = landTrainQueuePath(root);
    mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
    writeFileSync(queueFile, `44295|p0 · parked: repair-lane head=${UNREP_HEAD} (conflict)\n`);
    const q = fileQueueStore(queueFile);
    noteRepairWake(root, { at: new Date(T0).toISOString(), pr: 44295, head: UNREP_HEAD, freshness: true });

    let clock = T0;
    for (let i = 0; i < REPAIR_POLICY.maxFailures; i++) {
      clock += mins(1);
      await repairRun({
        stateRoot: root,
        now: new Date(clock),
        prs: [{ number: 44295, head: UNREP_HEAD, base: 'main', draft: false, state: 'OPEN', title: 'bad', author: 'dev', files: ['src/x.ts'], headRef: 'dev/44295' }],
        policy: REPAIR_POLICY,
        incident: null,
        behind: () => 500,
        repair: async (t) => ({ pr: t.pr, head: t.head, result: 'red', why: 'focused test TS error' }),
        post: () => {},
      });
    }

    const lines = q.read();
    expect(lines).toHaveLength(1);
    expect(isRepairParkedNote(lines[0]!.note)).toBe(true);
    expect(lines[0]!.note).toContain('unrepairable');
    expect(lines[0]!.note).toContain(`head=${UNREP_HEAD}`);
    expect(lines[0]!.note.startsWith('p0 ')).toBe(true);

    // pickTrain must skip unrepairable parked lines without hitting resolve/delete.
    let resolveCalled = false;
    const picked = await pickTrain({
      queue: q,
      resolve: async () => { resolveCalled = true; return { cars: [], skipped: [] }; },
      runTrain: async () => { throw new Error('unexpected'); },
      ledger: () => {},
      wait: async () => {},
    }, TRAIN_POLICY, new Set(), new Set());
    expect(picked).toEqual([]);
    expect(resolveCalled).toBe(false);
    expect(q.read()).toHaveLength(1);
  });

  test('regression: fire stuck in running while run ledger is done is collected on the next beat even without a launcher', async () => {
    const root = mkdtempSync(join(tmpdir(), 'trigger-reap-done-'));
    dirs.push(root);
    const db = openTriggerRegistry(root);
    const decl = makeTriggerDecl('landing-heal', '*/10 * * * *');
    const win1 = '2026-12-08T10:20:00.000Z';
    const runId = 'run-no-launcher-1';
    try {
      registerTrigger(db, decl, { now: new Date(Date.parse(win1) - mins(1)) });
      db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, run_id, updated_at, cause)
        VALUES ('landing-heal', ?, 'live', 'running', 1, ?, ?, 'cron')`)
        .run(win1, runId, win1);
      writeDoneRunLedger(root, 'landing-heal', runId, '2026-12-08T10:21:00.000Z');
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      writeFileSync(join(root, 'land-graph', 'repair-lane.json'), '{}');

      let ranNext = 0;
      const deps: TriggerTickDeps = {
        now: () => new Date('2026-12-08T10:31:00.000Z'),
        vars: { stateRoot: root, seatState: root },
        runGraph: async (_d, _inp, id) => { ranNext++; return { status: 'done', runId: id }; },
        postCard: async () => 'card',
        scheduleAction: async () => {},
      };
      const events = await tickTriggers(db, deps, { only: 'landing-heal' });
      const fires = listFires(db, 'landing-heal');
      expect(events.some(e => e.window === win1 && e.event === 'done')).toBe(true);
      expect(fires.find(f => f.window === win1)?.status).toBe('done');
      expect(ranNext).toBe(1);
    } finally {
      db.close();
    }
  });
});
