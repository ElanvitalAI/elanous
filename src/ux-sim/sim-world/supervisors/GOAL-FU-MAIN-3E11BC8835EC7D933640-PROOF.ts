// GOAL-FU-MAIN-3E11BC8835EC7D933640-PROOF — Prove FU-MAIN-3E11BC8835EC7D933640: stale pregate receipts and unreachable hosts stay open while fresh reachable receipts satisfy
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import {
  armWaker,
  defaultWaitProbes,
  evaluateWaker,
  measurePredicate,
  retireStaleWaker,
  type SelfTimerDeps,
} from '../../../msg/self-timer-watch.js';
import {
  recordHostReadinessHeartbeat,
  recordWorldEvents,
  resetResourceLedgerCache,
  resourceLedgerPath,
} from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testFile = 'src/msg/self-timer-watch.test.ts';
const pinnedTestName = 'WATCH-PREGATE-RECEIPT-STALE-HOST-FALSE-DONE-2: pregate-receipt freshness and host reachability > acceptance matrix: stale-receipt and host-unreachable stay open while fresh reachable satisfies';
const pinnedFilter = 'acceptance matrix: stale-receipt and host-unreachable stay open while fresh reachable satisfies';

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;

function writeReceipt(greenDir: string, pr: number, head12: string, host: string, finishedAtMs: number): string {
  const laneDir = join(greenDir, `${pr}-${head12}-${host}`);
  mkdirSync(laneDir, { recursive: true });
  const receiptPath = join(laneDir, 'receipt.json');
  writeFileSync(
    receiptPath,
    JSON.stringify({ pr, head: head12.repeat(3).slice(0, 40), host, finishedAt: new Date(finishedAtMs).toISOString() }),
  );
  const t = new Date(finishedAtMs);
  utimesSync(receiptPath, t, t);
  utimesSync(laneDir, t, t);
  return laneDir;
}

function runPinnedTest(cwd: string) {
  const run = spawnSync(process.execPath, ['test', testFile, '-t', pinnedFilter], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  return {
    status: run.status,
    error: run.error?.message ?? null,
    signal: run.signal,
    output: `${run.stdout ?? ''}\n${run.stderr ?? ''}`,
  };
}

function buildRepairRemovedUniverse(root: string): void {
  const levels = ['', 'src', 'src/msg'];
  for (let i = 0; i < levels.length; i++) {
    const dir = levels[i]!;
    mkdirSync(join(root, dir), { recursive: true });
    const omit = i + 1 < levels.length ? [levels[i + 1]!.split('/').at(-1)!] : ['self-timer-watch.test.ts'];
    for (const entry of readdirSync(join(repo, dir))) {
      if (!omit.includes(entry)) symlinkSync(join(repo, dir, entry), join(root, dir, entry));
    }
  }
  const source = readFileSync(join(repo, testFile), 'utf8');
  const repairBlock = [
    '        {',
    "          event: 'world-actor',",
    '          at: new Date(armedAtMs - 2 * MIN_MS).toISOString(),',
    "          by: 'loop:guardian',",
    "          actor: { id: 'host:sim-host-hb-down', kind: 'host', host: 'sim-host-hb-down', mode: 'owner',",
    "            meta: { readiness: { verdict: 'not-ready', at: new Date(armedAtMs - 2 * MIN_MS).toISOString(), failed: ['ssh'] } } },",
    '        },',
    '',
  ].join('\n');
  if (source.split(repairBlock).length !== 2) {
    throw new Error('repair block in self-timer-watch.test.ts no longer has the expected shape');
  }
  writeFileSync(join(root, testFile), source.replace(repairBlock, ''));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-3E11BC8835EC7D933640-PROOF',
    title: 'Prove FU-MAIN-3E11BC8835EC7D933640: stale pregate receipts and unreachable hosts stay open while fresh reachable receipts satisfy',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'pregate-watch-proof');
      const greenDir = join(root, 'PREGATE-GREEN');
      mkdirSync(greenDir, { recursive: true });
      const prevGreenEnv = process.env.ELANOUS_PREGATE_GREEN_DIR;
      process.env.ELANOUS_PREGATE_GREEN_DIR = greenDir;
      try {
        const armedAtMs = Date.now() - 2 * MIN_MS;
        let nowMs = armedAtMs;
        let seq = 0;
        const notices: { seat: string; body: string }[] = [];
        const ledger = new CommitmentLedger({
          root: join(root, 'commitments'),
          now: () => new Date(nowMs),
          newId: () => `c-${++seq}`,
        });
        const ledgerFile = resourceLedgerPath(root);
        recordWorldEvents([
          {
            event: 'world-sweep',
            at: new Date(armedAtMs - 10 * MIN_MS).toISOString(),
            by: 'loop:guardian',
            scope: 'sim-host-down',
            ok: false,
            error: 'ssh connect timeout',
            appeared: [],
            gone: [],
            beats: {},
            counts: {},
          },
          {
            event: 'world-actor',
            at: new Date(armedAtMs - 2 * MIN_MS).toISOString(),
            by: 'loop:guardian',
            actor: {
              id: 'host:sim-host-hb-down',
              kind: 'host',
              host: 'sim-host-hb-down',
              mode: 'owner',
              meta: { readiness: { verdict: 'not-ready', at: new Date(armedAtMs - 2 * MIN_MS).toISOString(), failed: ['ssh'] } },
            },
          },
          {
            event: 'world-sweep',
            at: new Date(armedAtMs - 5 * MIN_MS).toISOString(),
            by: 'loop:guardian',
            scope: 'sim-host-up',
            ok: true,
            appeared: [],
            gone: [],
            beats: {},
            counts: {},
          },
        ], ledgerFile);
        recordHostReadinessHeartbeat({
          host: 'sim-host-hb-down',
          at: new Date(armedAtMs - 2 * MIN_MS).toISOString(),
          sshAvailable: false,
          maintenance: false,
          gateProtected: false,
          tools: {},
        }, ledgerFile);
        resetResourceLedgerCache();

        const deps: SelfTimerDeps = {
          root: join(root, 'wakers'),
          ledger,
          now: () => new Date(nowMs),
          probes: defaultWaitProbes(root),
          newId: () => `w-${++seq}`,
          postNotice: async (seat, body) => {
            notices.push({ seat, body });
            return notices.length;
          },
        };

        const staleEntry = ledger.add({ seat: 'TC', sessionId: 's-stale', text: 'stale receipt PR', evidence: 'req' }).entry;
        const unreachEntry = ledger.add({ seat: 'TC', sessionId: 's-unreach', text: 'unreachable sweep host PR', evidence: 'req' }).entry;
        const hbUnreachEntry = ledger.add({ seat: 'TC', sessionId: 's-hb', text: 'unreachable heartbeat host PR', evidence: 'req' }).entry;
        const exactEntry = ledger.add({ seat: 'TC', sessionId: 's-exact', text: 'exact armedAt reachable PR', evidence: 'req' }).entry;

        const staleWaker = armWaker({ seat: 'TC', commitmentId: staleEntry.id, condition: 'pregate-receipt:43001', autoClose: true }, deps).waker;
        const unreachWaker = armWaker({ seat: 'TC', commitmentId: unreachEntry.id, condition: 'pregate-receipt:43002', autoClose: true }, deps).waker;
        const hbUnreachWaker = armWaker({ seat: 'TC', commitmentId: hbUnreachEntry.id, condition: 'pregate-receipt:43003', autoClose: true }, deps).waker;
        const exactWaker = armWaker({ seat: 'TC', commitmentId: exactEntry.id, condition: 'pregate-receipt:43004', autoClose: true }, deps).waker;

        writeReceipt(greenDir, 43001, 'aaaaaaaaaaaa', 'sim-host-up', armedAtMs - HOUR_MS);
        writeReceipt(greenDir, 43002, 'bbbbbbbbbbbb', 'sim-host-down', armedAtMs + MIN_MS);
        writeReceipt(greenDir, 43003, 'cccccccccccc', 'sim-host-hb-down', armedAtMs + MIN_MS);
        const exactLane = writeReceipt(greenDir, 43004, 'dddddddddddd', 'sim-host-up', armedAtMs);

        nowMs = armedAtMs + 2 * MIN_MS;

        const stalePred = await measurePredicate('pregate-receipt:43001', { seat: 'TC', sinceIso: staleWaker.armedAt }, deps);
        if (stalePred.kind !== 'not-met' || stalePred.reason !== 'stale-receipt') {
          return simWorldFailure('stale-receipt predicate mismatch', `expected stale-receipt not-met, got ${JSON.stringify(stalePred)}`);
        }

        const unreachPred = await measurePredicate('pregate-receipt:43002', { seat: 'TC', sinceIso: unreachWaker.armedAt }, deps);
        if (unreachPred.kind !== 'not-met' || unreachPred.reason !== 'host-unreachable') {
          return simWorldFailure('sweep host-unreachable predicate mismatch', `expected host-unreachable not-met, got ${JSON.stringify(unreachPred)}`);
        }

        const hbPred = await measurePredicate('pregate-receipt:43003', { seat: 'TC', sinceIso: hbUnreachWaker.armedAt }, deps);
        if (hbPred.kind !== 'not-met' || hbPred.reason !== 'host-unreachable') {
          return simWorldFailure('heartbeat host-unreachable predicate mismatch', `expected host-unreachable not-met, got ${JSON.stringify(hbPred)}`);
        }

        const exactPred = await measurePredicate('pregate-receipt:43004', { seat: 'TC', sinceIso: exactWaker.armedAt }, deps);
        if (exactPred.kind !== 'met' || exactPred.evidence !== `receipt ${exactLane}`) {
          return simWorldFailure('exact fresh reachable predicate mismatch', `expected met receipt ${exactLane}, got ${JSON.stringify(exactPred)}`);
        }

        const staleEval = await evaluateWaker('TC', staleWaker.id, deps);
        const unreachEval = await evaluateWaker('TC', unreachWaker.id, deps);
        const hbEval = await evaluateWaker('TC', hbUnreachWaker.id, deps);
        const exactEval = await evaluateWaker('TC', exactWaker.id, deps);
        if (staleEval.outcome !== 'pending' || unreachEval.outcome !== 'pending' || hbEval.outcome !== 'pending' || exactEval.outcome !== 'fired') {
          return simWorldFailure(
            'waker evaluation outcomes mismatch',
            JSON.stringify({ stale: staleEval.outcome, unreach: unreachEval.outcome, hb: hbEval.outcome, exact: exactEval.outcome }),
          );
        }

        if (
          ledger.get('TC', staleEntry.id)?.status !== 'open' ||
          ledger.get('TC', unreachEntry.id)?.status !== 'open' ||
          ledger.get('TC', hbUnreachEntry.id)?.status !== 'open' ||
          ledger.get('TC', exactEntry.id)?.status !== 'done' ||
          notices.length !== 1 ||
          !notices[0]!.body.includes('43004')
        ) {
          return simWorldFailure('commitment ledger or notice state mismatch', JSON.stringify({ notices }));
        }

        nowMs = Date.parse(staleWaker.deadlineAt) + HOUR_MS;
        const staleRetire = await retireStaleWaker('TC', staleWaker.id, deps);
        const unreachRetire = await retireStaleWaker('TC', unreachWaker.id, deps);
        if (
          staleRetire.outcome !== 'stale-cancelled' ||
          !staleRetire.waker.evidence?.includes('stale-receipt') ||
          unreachRetire.outcome !== 'stale-cancelled' ||
          !unreachRetire.waker.evidence?.includes('host-unreachable') ||
          ledger.get('TC', staleEntry.id)?.status !== 'open' ||
          ledger.get('TC', unreachEntry.id)?.status !== 'open'
        ) {
          return simWorldFailure('stale retirement mismatch', JSON.stringify({ staleRetire, unreachRetire }));
        }

        const fixed = runPinnedTest(repo);
        if (fixed.error || fixed.signal || fixed.status !== 0 || !/^\s*1 pass\s*$/m.test(fixed.output) || !/^\s*0 fail\s*$/m.test(fixed.output)) {
          return simWorldFailure('C1/U1: pinned acceptance test failed on repo', JSON.stringify(fixed));
        }

        const mutantDir = join(ctx.universeRoot, 'repair-removed');
        buildRepairRemovedUniverse(mutantDir);
        const before = runPinnedTest(mutantDir);
        if (
          before.error ||
          before.signal ||
          before.status !== 1 ||
          !before.output.includes(`(fail) ${pinnedTestName}`) ||
          !/^\s*0 pass\s*$/m.test(before.output) ||
          !/^\s*1 fail\s*$/m.test(before.output)
        ) {
          return simWorldFailure('E1: disabling repair did not restore pinned failure', JSON.stringify(before));
        }

        ctx.recorder.event('fu-main-3e11bc8835ec7d933640-proof', {
          staleReason: stalePred.reason,
          unreachReason: unreachPred.reason,
          hbReason: hbPred.reason,
          exactEvidence: exactPred.evidence,
          fixed: '1 pass / 0 fail',
          removed: '0 pass / 1 fail',
          pinnedTestName,
        });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 0 });
        return { ok: true };
      } catch (error) {
        return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
      } finally {
        resetResourceLedgerCache();
        if (prevGreenEnv === undefined) delete process.env.ELANOUS_PREGATE_GREEN_DIR;
        else process.env.ELANOUS_PREGATE_GREEN_DIR = prevGreenEnv;
      }
    },
  },
];
