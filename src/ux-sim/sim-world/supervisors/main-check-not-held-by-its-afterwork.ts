// MAIN-CHECK-NOT-HELD-BY-ITS-AFTERWORK — The work after a green main never holds the next check of main
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { wideCheckDue, wideCheckPath, wideCheckRecords, type WideCheckDue } from '../../../kit/gate-desk/cheap-check.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { consumeWideCheckAfterMain, type WideCheckPorts } from '../../../kit/gate-desk/wide-check.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { mainStatus } from '../../../land-graph/train/main-status.js';
import { refreshMain, serveMainStatus } from '../../../land-graph/train/main-refresh.js';
import type { MainVerifier } from '../../../land-graph/train/main-red-kpi.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROW_COUNT = 1_000; // source: cell done-when (1,000 waiting wide-check rows)
const WAIT_MS = 1_500; // source: simkit bounded wait for non-blocking main check
const SCHEDULE_SLACK_MS = 250; // source: simkit event-loop scheduling jitter above baseline

function seedWideCheckRows(stateRoot: string, count: number, basePr: number, mainSha: string, at: string): void {
  const path = wideCheckPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const pr = basePr + i;
    const row: WideCheckDue = {
      pr,
      head: pr.toString(16).padStart(40, '0'),
      main: mainSha,
      tests: 10,
      of: 12,
      at,
      omitted: [`src/omitted-${pr}.test.ts`],
    };
    lines.push(JSON.stringify(row));
  }
  writeFileSync(path, lines.join('\n') + '\n');
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

async function raceTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        // Bounded wait so a blocked main check fails fast instead of hanging the sim.
        timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms waiting for ${label}`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIN-CHECK-NOT-HELD-BY-ITS-AFTERWORK',
    title: 'The work after a green main never holds the next check of main',
    async run(ctx) {
      const fail = (reason: string, data: unknown) => simWorldFailure(reason, JSON.stringify(data));
      const kinds = loadJobKinds();
      const baseNowMs = Date.parse('2026-12-31T03:00:00.000Z');
      const now = new Date(baseNowMs);
      const head1 = '1'.repeat(40);
      const head2 = '2'.repeat(40);
      const baseMain = '0'.repeat(40);

      // 1. C1a + U1: With 1,000 waiting wide-check rows, product mainRatchetGate writes the green verdict and main-verify.lock is free as soon as the verdict is written.
      {
        const root = join(ctx.universeRoot, 'c1-lock-free');
        const store = liveDeskStore(root);
        const lockPath = join(root, 'land-rail', 'main-verify.lock');
        seedWideCheckRows(root, ROW_COUNT, 1000, baseMain, now.toISOString());
        if (wideCheckDue(root).length !== ROW_COUNT) {
          return fail('U1: expected 1,000 seeded wide-check rows', { count: wideCheckDue(root).length });
        }

        const gateAfterwork = deferred();
        const afterworkStarted = deferred();
        const afterworkDone = deferred();
        let commentCalls = 0;
        let lockHeldAtAfterworkStart: boolean | undefined;

        const ports: WideCheckPorts = {
          isPrInMain: () => ({ ok: true, landed: true }),
          commentPr: async () => {
            commentCalls++;
            if (commentCalls === 1) {
              afterworkStarted.resolve();
              await gateAfterwork.promise;
            }
            return true;
          },
          openBoardCell: input => ({ ok: true, id: input.id }),
        };

        const gate = mainRatchetGate(root, () => head1, async () => [], () => {}, undefined, undefined, () => now);
        const verifier = {
          ready: () => true,
          clock: () => now,
          gate,
          check: async () => ({ rc: 0, out: '' }),
          onMainChecked: async (h: string, run: { rc: number; out: string }, signal?: AbortSignal) => {
            // Observe main-verify.lock at the instant afterwork starts (right after the verdict is written).
            lockHeldAtAfterworkStart = existsSync(lockPath);
            await consumeWideCheckAfterMain({
              stateRoot: root,
              store,
              kinds,
              checkedMain: h,
              run,
              now: baseNowMs + 1_000,
              ports,
              signal,
            });
            afterworkDone.resolve();
          },
        } as unknown as MainVerifier;

        try {
          await raceTimeout(refreshMain(root, verifier), WAIT_MS, 'refreshMain to return while afterwork is paused');
        } catch (e) {
          gateAfterwork.resolve();
          return fail('C1: refreshMain blocked on afterwork', { error: e instanceof Error ? e.message : String(e) });
        }

        await raceTimeout(afterworkStarted.promise, WAIT_MS, 'afterwork to start in background');
        const lockStillHeld = existsSync(lockPath);
        const statusAfter = mainStatus(root, now, head1).row;
        ctx.recorder.event('c1.lock-free', { lockHeldAtAfterworkStart, lockStillHeld, status: statusAfter?.status, head: statusAfter?.head });
        if (lockHeldAtAfterworkStart || lockStillHeld) {
          gateAfterwork.resolve();
          return fail('C1: main-verify.lock still held after verdict was written', { lockHeldAtAfterworkStart, lockStillHeld });
        }
        if (statusAfter?.status !== 'green' || statusAfter.head !== head1) {
          gateAfterwork.resolve();
          return fail('U1: green verdict not written through product gate', { statusAfter });
        }

        gateAfterwork.resolve();
        await raceTimeout(afterworkDone.promise, 15_000, 'afterwork to finish 1,000 rows');
        if (wideCheckDue(root).length !== 0 || commentCalls !== ROW_COUNT) {
          return fail('U1: expected all 1,000 rows to close in background', { due: wideCheckDue(root).length, commentCalls });
        }
      }

      // 2. C1b: Measure the usual schedule with 0 waiting rows, then verify that with 1,000 waiting rows the next check starts at its usual time.
      {
        const measureNextCheckDelayMs = async (root: string, seedRows: boolean) => {
          const store = liveDeskStore(root);
          if (seedRows) seedWideCheckRows(root, ROW_COUNT, 3000, baseMain, now.toISOString());

          let tip = head1;
          const checkedHeads: string[] = [];
          const gateAfterwork = deferred();
          const secondCheckStarted = deferred();
          const secondCheckDone = deferred();
          let afterworkCalls = 0;
          let inFlightAfterwork = 0;
          let maxInFlightAfterwork = 0;
          let check1EndedAt = 0;
          let check2StartedAt = 0;

          const ports: WideCheckPorts = {
            isPrInMain: () => ({ ok: true, landed: false }),
            commentPr: () => true,
            openBoardCell: input => ({ ok: true, id: input.id }),
          };

          const gate = mainRatchetGate(root, () => tip, async () => [], () => {}, undefined, undefined, () => now);
          const verifier = {
            ready: () => true,
            clock: () => now,
            gate,
            check: async (h: string) => {
              checkedHeads.push(h);
              if (h === head1) {
                // Main moves while check #1 is running, so check #2 is due on the immediate schedule.
                tip = head2;
                check1EndedAt = Date.now();
              } else if (h === head2) {
                check2StartedAt = Date.now();
                secondCheckStarted.resolve();
              }
              return { rc: 0, out: '' };
            },
            onMainChecked: async (h: string, run: { rc: number; out: string }, signal?: AbortSignal) => {
              afterworkCalls++;
              inFlightAfterwork++;
              maxInFlightAfterwork = Math.max(maxInFlightAfterwork, inFlightAfterwork);
              try {
                if (seedRows && afterworkCalls === 1) await gateAfterwork.promise;
                await consumeWideCheckAfterMain({
                  stateRoot: root,
                  store,
                  kinds,
                  checkedMain: h,
                  run,
                  now: baseNowMs + 2_000,
                  ports,
                  signal,
                });
                if (h === head2) secondCheckDone.resolve();
              } finally {
                inFlightAfterwork--;
              }
            },
          } as unknown as MainVerifier;

          const stop = serveMainStatus(root, verifier);
          try {
            await raceTimeout(secondCheckStarted.promise, WAIT_MS, 'next main check to start');
          } catch (e) {
            gateAfterwork.resolve();
            await stop();
            throw e;
          }
          gateAfterwork.resolve();
          await raceTimeout(secondCheckDone.promise, 15_000, 'queued afterwork for head2 to finish');
          await stop();
          return { delayMs: Math.max(0, check2StartedAt - check1EndedAt), checkedHeads, maxInFlightAfterwork };
        };

        const baseline = await measureNextCheckDelayMs(join(ctx.universeRoot, 'c1-baseline'), false);
        let withRows: Awaited<ReturnType<typeof measureNextCheckDelayMs>>;
        try {
          withRows = await measureNextCheckDelayMs(join(ctx.universeRoot, 'c1-next-check'), true);
        } catch (e) {
          return fail('C1: next main check was held by afterwork', { baselineDelayMs: baseline.delayMs, error: e instanceof Error ? e.message : String(e) });
        }

        const scheduleLimitMs = Math.max(baseline.delayMs * 5, baseline.delayMs + SCHEDULE_SLACK_MS);
        ctx.recorder.event('c1.next-check', {
          baselineDelayMs: baseline.delayMs,
          withRowsDelayMs: withRows.delayMs,
          scheduleLimitMs,
          checkedHeads: withRows.checkedHeads,
          maxInFlightAfterwork: withRows.maxInFlightAfterwork,
        });
        if (withRows.delayMs > scheduleLimitMs) {
          return fail('C1: next main check missed its usual schedule', { baselineDelayMs: baseline.delayMs, withRowsDelayMs: withRows.delayMs, scheduleLimitMs });
        }
        if (withRows.maxInFlightAfterwork > 1) {
          return fail('C1: concurrent onMainChecked runs overlapped', { maxInFlightAfterwork: withRows.maxInFlightAfterwork });
        }
        if (withRows.checkedHeads[0] !== head1 || !withRows.checkedHeads.includes(head2)) {
          return fail('C1: expected head1 then head2 to be checked', { checkedHeads: withRows.checkedHeads });
        }
      }

      // 3. E1: The after-work is cut off in the middle; the next round goes on with the rows that are left and none is counted twice.
      {
        const root = join(ctx.universeRoot, 'e1-cutoff');
        const store = liveDeskStore(root);
        seedWideCheckRows(root, 10, 5000, baseMain, now.toISOString());

        const commentedPrs: number[] = [];
        const ac = new AbortController();
        const ports: WideCheckPorts = {
          isPrInMain: () => ({ ok: true, landed: true }),
          commentPr: (pr) => {
            commentedPrs.push(pr);
            if (commentedPrs.length === 4) ac.abort();
            return true;
          },
          openBoardCell: input => ({ ok: true, id: input.id }),
        };

        const round1 = await consumeWideCheckAfterMain({
          stateRoot: root,
          store,
          kinds,
          checkedMain: head1,
          run: { rc: 0, out: '' },
          now: baseNowMs + 3_000,
          ports,
          signal: ac.signal,
        });
        const dueAfter1 = wideCheckDue(root).length;
        ctx.recorder.event('e1.round1', { closed: round1.closed.length, dueAfter1 });
        if (round1.closed.length !== 4 || dueAfter1 !== 6) {
          return fail('E1: expected 4 closed and 6 remaining after cutoff', { round1, dueAfter1 });
        }

        const round2 = await consumeWideCheckAfterMain({
          stateRoot: root,
          store,
          kinds,
          checkedMain: head1,
          run: { rc: 0, out: '' },
          now: baseNowMs + 4_000,
          ports,
        });
        const dueAfter2 = wideCheckDue(root).length;
        const recs = wideCheckRecords(root);
        const rawClosedRows = readFileSync(wideCheckPath(root), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map(line => JSON.parse(line) as WideCheckDue)
          .filter(r => r.status === 'verified');
        const closedRecordKeys = new Set(rawClosedRows.map(r => `${r.pr}:${r.head}`));
        const allClosedPrs = new Set([...round1.closed.map(r => r.pr), ...round2.closed.map(r => r.pr)]);
        const uniqueCommented = new Set(commentedPrs).size;
        ctx.recorder.event('e1.round2', {
          closed: round2.closed.length,
          dueAfter2,
          totalComments: commentedPrs.length,
          uniqueCommented,
          rawClosedCount: rawClosedRows.length,
          uniqueClosedRecords: closedRecordKeys.size,
        });
        if (
          !recs.ok
          || recs.rows.length !== 10
          || !recs.rows.every(r => r.status === 'verified' && r.checkedMain === head1)
          || round2.closed.length !== 6
          || dueAfter2 !== 0
          || allClosedPrs.size !== 10
          || rawClosedRows.length !== 10
          || closedRecordKeys.size !== 10
          || commentedPrs.length !== 10
          || uniqueCommented !== 10
        ) {
          return fail('E1: expected remaining 6 rows to close with no duplicate records or comments', {
            round2,
            dueAfter2,
            rawClosedCount: rawClosedRows.length,
            uniqueClosedRecords: closedRecordKeys.size,
            commentedPrs,
            uniqueCommented,
          });
        }
      }

      return { ok: true };
    },
  },
];
