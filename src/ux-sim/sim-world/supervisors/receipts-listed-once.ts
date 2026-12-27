// RECEIPTS-LISTED-ONCE — The scene that RECEIPTS-LISTED-ONCE promised
// Exercises gateDeskScaleWith -> liveDispatch -> liveSameHeadGreen -> freshPregateReceiptIndex
// against synthetic 390-item queues in ctx.universeRoot, verifying C1, E1, and U1.
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { pregateKpiRow, submit, type DispatchReport } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveSameHeadGreen, loadJobKinds, type ScaleTickReport } from '../../../kit/gate-desk/live.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { indexPregateReceiptDirs, pregateLaneDir, writePregateReceipt } from '../../../kit/receipt/index.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const QUEUED_ITEMS = 390;
const BASE_PR_UNCHANGED = 51_000;
const BASE_PR_CHANGED = 52_000;

const head = (n: number): string => n.toString(16).padStart(40, 'a');

const seedGreenReceipt = (lane: string, pr: number, sha: string): void => {
  const dir = join(lane, `${pr}-${sha.slice(0, 12)}-light`);
  const row = {
    pr,
    head: sha,
    host: 'desk-sim',
    status: 'LIGHT_PASS_NOT_FULL_GATE',
    steps: [{ name: 'focused', exit: 0 }],
  };
  writePregateReceipt(dir, row, row);
  writeFileSync(join(dir, 'focused.raw'), 'ok\n');
};

const readLastTick = (root: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(readFileSync(join(agentHome(root, 'gate-desk'), 'last-tick.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
};

interface TickRunOpts {
  readonly root: string;
  readonly seatState: string;
  readonly jobs: ReadonlyArray<{ pr: number; head: string }>;
  readonly onRoom?: () => void;
  readonly onAsked?: (askedCount: number) => void;
  readonly throwOnLaunch?: boolean;
}

async function runDeskTick(opts: TickRunOpts): Promise<{
  lists: number;
  asked: number;
  earlyTick: Record<string, unknown> | null;
  finalTick: Record<string, unknown> | null;
  summary: ScaleTickReport | null;
  threw: boolean;
  keysByPr: ReadonlyMap<number, string>;
}> {
  mkdirSync(opts.root, { recursive: true });
  const prevStateDir = process.env.ELANOUS_STATE_DIR;
  const prevLedger = process.env.RESOURCE_FACTS_LEDGER;
  let lists = 0;
  let asked = 0;
  let earlyTick: Record<string, unknown> | null = null;
  let summary: ScaleTickReport | null = null;
  let threw = false;
  const keysByPr = new Map<number, string>();

  try {
    process.env.ELANOUS_STATE_DIR = opts.root;
    const ledgerPath = (process.env.RESOURCE_FACTS_LEDGER = resourceLedgerPath(opts.root));
    const nowMs = Date.UTC(2026, 11, 23, 8, 7, 0);
    const host = 'desk-sim';
    const registered = writeHost(
      { op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'isolated desk room' },
      { ledgerPath, now: new Date(nowMs) },
    );
    const at = new Date(nowMs).toISOString();
    const readiness = {
      verdict: 'ready' as const,
      at,
      failed: [],
      repoLagH: 0,
      probeHealthRevision: registered.after?.registryHealthRevision,
      passed: ['base', 'gate_role', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'data_disk'],
    };
    recordWorldEvents([{
      event: 'world-actor',
      at,
      by: 'GUARDIAN',
      actor: {
        id: `host:${host}`,
        kind: 'host',
        mode: 'owner',
        registered: true,
        host,
        meta: {
          tags: ['role:gate'],
          registryHealth: 'ready',
          health: 'healthy',
          ncpu: 64,
          load1: 0,
          loadAt: at,
          memAvailGb: 256,
          readiness,
          capability: healMeasurements(readiness, null),
        },
      },
    }], ledgerPath);

    const store = liveDeskStore(opts.root);
    const kinds = loadJobKinds();
    for (let i = 0; i < opts.jobs.length; i++) {
      const item = opts.jobs[i]!;
      const { job } = submit(
        store,
        kinds,
        {
          kind: 'pregate-light',
          by: 'OP',
          params: { pr: String(item.pr), head: item.head },
        },
        nowMs - 10_000 + i,
      );
      keysByPr.set(item.pr, job.key);
    }

    const tick = gateDeskScaleWith({
      mailbox: () => ({}),
      pregateKpi: () => pregateKpiRow([], [], nowMs),
      verdictStep: () => ({ ok: true, why: 'sim' }),
      boundary: {
        room: (lane) => {
          earlyTick = readLastTick(opts.root);
          opts.onRoom?.();
          if (opts.throwOnLaunch && earlyTick?.kpi) {
            throw new Error('policy tick_budget_sec limit reached');
          }
          return lane === 'pregate' ? [{ host, free: 4, slotCap: 25, tscSlots: 4 }] : [];
        },
        laneCap: () => null,
        launch: () => process.pid,
        sameHead: () => {
          const real = liveSameHeadGreen({
            seatState: opts.seatState,
            list: (...args) => {
              lists++;
              return indexPregateReceiptDirs(...args);
            },
          });
          return (pr, sha) => {
            asked++;
            opts.onAsked?.(asked);
            return real(pr, sha);
          };
        },
      },
    });

    try {
      const res = await tick({ stateRoot: opts.root, nowMs });
      summary = res.summary as ScaleTickReport;
    } catch {
      threw = true;
    }
  } finally {
    if (prevLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = prevLedger;
    if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevStateDir;
  }

    return {
    lists,
    asked,
    earlyTick,
    finalTick: readLastTick(opts.root),
    summary,
    threw,
    keysByPr,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RECEIPTS-LISTED-ONCE',
    title: 'The scene that RECEIPTS-LISTED-ONCE promised',
    async run(ctx) {
      // 1) U1 / C1: 390 queued items with unchanged receipts folder -> 1 folder read, last-tick.json written before batch starts.
      const seatUnchanged = join(ctx.universeRoot, 'seat-unchanged');
      const laneUnchanged = pregateLaneDir('PREGATE-GREEN', seatUnchanged);
      mkdirSync(laneUnchanged, { recursive: true });
      seedGreenReceipt(laneUnchanged, BASE_PR_UNCHANGED, head(BASE_PR_UNCHANGED));

      const unchangedJobs = Array.from({ length: QUEUED_ITEMS }, (_, i) => ({
        pr: BASE_PR_UNCHANGED + i,
        head: head(BASE_PR_UNCHANGED + i),
      }));
      const unchangedRun = await runDeskTick({
        root: join(ctx.universeRoot, 'desk-unchanged'),
        seatState: seatUnchanged,
        jobs: unchangedJobs,
      });

      // 2) U1 / C1: 390 queued items interrupted at policy time limit -> pre-batch last-tick.json survives on disk.
      const cutRun = await runDeskTick({
        root: join(ctx.universeRoot, 'desk-cut'),
        seatState: seatUnchanged,
        jobs: unchangedJobs,
        throwOnLaunch: true,
      });

      // 3) E1: mid-batch folder change -> reread receipts, new passing receipt recognized immediately,
      //    previous-head receipt cannot satisfy new-head item, and completion updates last-tick.json.
      const seatChanged = join(ctx.universeRoot, 'seat-changed');
      const laneChanged = pregateLaneDir('PREGATE-GREEN', seatChanged);
      mkdirSync(laneChanged, { recursive: true });
      // Previous-head receipt for BASE_PR_CHANGED
      seedGreenReceipt(laneChanged, BASE_PR_CHANGED, head(BASE_PR_CHANGED));
      const newHeadForFirst = head(BASE_PR_CHANGED + 999);
      const midBatchPr = BASE_PR_CHANGED + QUEUED_ITEMS - 1;
      const changedJobs = Array.from({ length: QUEUED_ITEMS }, (_, i) => ({
        pr: BASE_PR_CHANGED + i,
        head: i === 0 ? newHeadForFirst : head(BASE_PR_CHANGED + i),
      }));

      let injectedMidBatch = false;
      const changedRun = await runDeskTick({
        root: join(ctx.universeRoot, 'desk-changed'),
        seatState: seatChanged,
        jobs: changedJobs,
        onAsked: (count) => {
          if (count === 2 && !injectedMidBatch) {
            injectedMidBatch = true;
            const beforeMtime = statSync(laneChanged).mtimeMs;
            seedGreenReceipt(laneChanged, midBatchPr, head(midBatchPr));
            const afterMtime = statSync(laneChanged).mtimeMs;
            if (afterMtime === beforeMtime) {
              const bumped = new Date(beforeMtime + 2_000);
              utimesSync(laneChanged, bumped, bumped);
            }
          }
        },
      });

      const unchangedAnswered = (unchangedRun.finalTick?.dispatch as DispatchReport | undefined)?.answered ?? [];
      const changedAnswered = (changedRun.finalTick?.dispatch as DispatchReport | undefined)?.answered ?? [];
      const cutLanes = (cutRun.finalTick?.lanes as Array<{ lane: string; queued: number }> | undefined) ?? [];
      const cutPregateQueued = cutLanes.find(l => l.lane === 'pregate')?.queued ?? 0;

      const checks = {
        unchangedAsked390: unchangedRun.asked === 390,
        unchangedListedOnce: unchangedRun.lists === 1,
        unchangedEarlyTickHasKpi: !!unchangedRun.earlyTick?.kpi,
        unchangedEarlyTickNoDispatch: !unchangedRun.earlyTick?.dispatch,
        unchangedAnsweredFirstOnly: unchangedAnswered.length === 1 && unchangedAnswered[0]!.key === unchangedRun.keysByPr.get(BASE_PR_UNCHANGED) && unchangedAnswered[0]!.receipt.includes(`${BASE_PR_UNCHANGED}-`),
        unchangedFinalTickUpdated: !!unchangedRun.finalTick?.dispatch && !!unchangedRun.finalTick?.verdict,

        cutThrew: cutRun.threw === true,
        cutLastTickSurvived: !!cutRun.finalTick?.kpi && !cutRun.finalTick?.error && !cutRun.finalTick?.dispatch && cutPregateQueued === 390,

        changedAsked390: changedRun.asked === 390,
        changedRereadOnce: changedRun.lists === 2,
        changedPreviousHeadRejected: !changedAnswered.some(a => a.key === changedRun.keysByPr.get(BASE_PR_CHANGED)),
        changedNewReceiptRecognized: changedAnswered.length === 1 && changedAnswered[0]!.key === changedRun.keysByPr.get(midBatchPr) && changedAnswered[0]!.receipt.includes(`${midBatchPr}-`),
        changedFinalTickUpdated: !!changedRun.finalTick?.dispatch && !!changedRun.finalTick?.verdict,
      };

      const passed = Object.values(checks).filter(Boolean).length;
      const total = Object.keys(checks).length;
      ctx.recorder.event('desk.receipts-listed-once', {
        checks,
        unchanged: { asked: unchangedRun.asked, lists: unchangedRun.lists, answered: unchangedAnswered },
        cut: { threw: cutRun.threw, queued: cutPregateQueued, hasKpi: !!cutRun.finalTick?.kpi, error: cutRun.finalTick?.error ?? null },
        changed: { asked: changedRun.asked, lists: changedRun.lists, answered: changedAnswered },
      });
      ctx.recorder.event('simkit.metric', { tasks: total, completed: passed });

      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
      if (failed.length > 0) {
        return simWorldFailure(
          `RECEIPTS-LISTED-ONCE failed checks: ${failed.join(', ')}`,
          JSON.stringify({ checks, failed }),
        );
      }
      return { ok: true };
    },
  },
];
