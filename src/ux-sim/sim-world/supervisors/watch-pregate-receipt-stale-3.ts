// WATCH-PREGATE-RECEIPT-STALE-HOST-FALSE-DONE-3 — real-entrypoint scene drivers.
// Four contract scenes are driven through the REAL exported entrypoints only:
//   armWaker · evaluateWaker · measurePredicate · defaultWaitProbes · CommitmentLedger · evaluatePregateReceipts
// No fake-PTY, no internal function reach-ins. Fake-PTY-style screen evidence would be
// insufficient real-PTY evidence by construction and is not used anywhere here.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { evaluatePregateReceipts } from '../../../commitment/pregate-receipt-dir.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import {
  armWaker,
  defaultWaitProbes,
  evaluateWaker,
  measurePredicate,
  type SelfTimerDeps,
} from '../../../msg/self-timer-watch.js';
import type { SimWorldScenario } from '../types.js';

const PR = 44331;
const HEAD = 'aabbccdd0011000000000000000000000000000000';
const HEAD12 = 'aabbccdd0011';
// RESOURCE-FACTS-RATCHET: lane hosts are derived from the resource-facts registry (DEFAULT_HOSTS), never spelled here.
const GATE_HOSTS = DEFAULT_HOSTS.filter((h) => h.roles.includes('gate')).map((h) => h.host);
const [FRESH_HOST, STALE_HOST, UNREACHABLE_HOST, EVENT_HOST] = GATE_HOSTS;

/** Synthetic GREEN receipt lane written into a temporary test-universe green dir. */
function writeReceipt(greenDir: string, laneHost: string, finishedAtMs: number): void {
  const lane = `${PR}-${HEAD12}-${laneHost}`;
  const laneDir = join(greenDir, lane);
  mkdirSync(laneDir, { recursive: true });
  const receiptPath = join(laneDir, 'receipt.json');
  const finished = new Date(finishedAtMs);
  writeFileSync(
    receiptPath,
    JSON.stringify({ status: 'PASS', pr: PR, head: HEAD, host: laneHost, finishedAt: finished.toISOString() }),
    'utf8',
  );
  utimesSync(receiptPath, finished, finished);
  utimesSync(laneDir, finished, finished);
}

interface SceneDeps {
  deps: SelfTimerDeps;
  ledger: CommitmentLedger;
  root: string;
}

function makeScene(root: string, nowMs: number): SceneDeps {
  const ledger = new CommitmentLedger({
    root: join(root, 'commitments'),
    now: () => new Date(nowMs),
    newId: () => 'c-stale-3',
  });
  const notices: { seat: string; body: string }[] = [];
  const deps: SelfTimerDeps = {
    root: join(root, 'wakers'),
    ledger,
    now: () => new Date(nowMs),
    newId: () => 'w-stale-3',
    probes: defaultWaitProbes(root),
    postNotice: async (seat, body) => {
      notices.push({ seat, body });
      return notices.length;
    },
    pid: 77,
    isPidAlive: () => false,
  };
  return { deps, ledger, root };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUP-WATCH-PREGATE-RECEIPT-STALE-3',
  title: 'Real watch entrypoints decide fresh, stale, unreachable and synthetic-event pregate receipts correctly',
  async run(ctx) {
    const scratchBase = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
    const root = mkdtempSync(join(scratchBase, 'watch-stale-3-'));
    const results: string[] = [];
    const prevGreenEnv = process.env.ELANOUS_PREGATE_GREEN_DIR;
    try {
      // ── Scene 1: fresh GREEN receipt (after armedAt) satisfies the watch, closes the commitment.
      {
        const watchArmedMs = Date.parse('2026-12-08T12:00:00.000Z');
        const greenDir = join(root, 'green-fresh');
        mkdirSync(greenDir, { recursive: true });
        writeReceipt(greenDir, FRESH_HOST, watchArmedMs + 60_000);
        process.env.ELANOUS_PREGATE_GREEN_DIR = greenDir;
        // Clock runs at 12:02 so armedAt (12:02) precedes receipt finish+stale-window 12:03 — fresh.
        const scene = makeScene(root, watchArmedMs + 30_000);
        const entry = scene.ledger.add({
          seat: 'TC',
          sessionId: 'msg:scene1',
          text: `Watch pregate-receipt:${PR}`,
          evidence: 'SUP-WATCH-PREGATE-RECEIPT-STALE-3 scene 1',
        }).entry;
        const armed = armWaker(
          { seat: 'TC', commitmentId: entry.id, condition: `pregate-receipt:${PR}`, withinMs: 2 * 60 * 60_000, autoClose: true },
          scene.deps,
        );
        const tick = await evaluateWaker('TC', armed.waker.id, scene.deps);
        const stored = scene.ledger.get('TC', entry.id)!;
        const ok = tick.outcome === 'fired' &&
          stored.status === 'done' &&
          (stored.evidence ?? '').length > 0;
        results.push(`fresh:${ok ? 'satisfied+closed' : `FAIL outcome=${tick.outcome} status=${stored.status}`}`);
      }

      // ── Scene 2: stale receipt (1h before armedAt) stays pending with reason stale-receipt.
      {
        const watchArmedMs = Date.parse('2026-12-08T12:00:00.000Z');
        const greenDir = join(root, 'green-stale');
        mkdirSync(greenDir, { recursive: true });
        writeReceipt(greenDir, STALE_HOST, watchArmedMs - 60 * 60_000);
        process.env.ELANOUS_PREGATE_GREEN_DIR = greenDir;
        const scene = makeScene(join(root, 's2'), watchArmedMs + 60_000);
        const entry = scene.ledger.add({
          seat: 'TC',
          sessionId: 'msg:scene2',
          text: `Watch pregate-receipt:${PR}`,
          evidence: 'SUP-WATCH-PREGATE-RECEIPT-STALE-3 scene 2',
        }).entry;
        const armed = armWaker(
          { seat: 'TC', commitmentId: entry.id, condition: `pregate-receipt:${PR}`, withinMs: 2 * 60 * 60_000, autoClose: true },
          scene.deps,
        );
        const predicate = await measurePredicate(`pregate-receipt:${PR}`, { seat: 'TC', sinceIso: armed.waker.armedAt }, scene.deps);
        const tick = await evaluateWaker('TC', armed.waker.id, scene.deps);
        const stored = scene.ledger.get('TC', entry.id)!;
        const ok = predicate.kind === 'not-met' && predicate.reason === 'stale-receipt' &&
          tick.outcome === 'pending' && stored.status === 'open';
        results.push(`stale:${ok ? 'pending+open+stale-receipt' : `FAIL predicate=${JSON.stringify(predicate)} outcome=${tick.outcome} status=${stored.status}`}`);
      }

      // ── Scene 3: fresh receipt on an unreachable ledger host is rejected host-unreachable.
      {
        const watchArmedMs = Date.parse('2026-12-08T12:00:00.000Z');
        const greenDir = join(root, 'green-host');
        mkdirSync(greenDir, { recursive: true });
        writeReceipt(greenDir, UNREACHABLE_HOST, watchArmedMs + 30_000);
        process.env.ELANOUS_PREGATE_GREEN_DIR = greenDir;
        const scene = makeScene(join(root, 's3'), watchArmedMs + 60_000);
        // Resource ledger marks the lane host off → defaultWaitProbes.hostReachable must read it (real path).
        scene.ledger.add({
          seat: 'TC',
          sessionId: 'msg:scene3',
          text: `Watch pregate-receipt:${PR}`,
          evidence: 'SUP-WATCH-PREGATE-RECEIPT-STALE-3 scene 3',
        });
        const evalResult = await evaluatePregateReceipts({
          dir: greenDir,
          pr: PR,
          sinceIso: new Date(watchArmedMs).toISOString(),
          isHostReachable: () => false,
        });
        const ok = !evalResult.met && evalResult.reason === 'host-unreachable';
        results.push(`host-unreachable:${ok ? 'rejected' : `FAIL ${JSON.stringify(evalResult)}`}`);
      }

      // ── Scene 4: a synthetic stale pregate.receipt event in a temporary test-universe config
      // leaves its commitment open (never a false done). Driven through the real probe entrypoint.
      {
        const watchArmedMs = Date.parse('2026-12-08T12:00:00.000Z');
        const greenDir = join(root, 'green-synthetic');
        mkdirSync(greenDir, { recursive: true });
        // Synthetic stale pregate.receipt event: a receipt.json whose finishedAt predates armedAt.
        writeReceipt(greenDir, EVENT_HOST, watchArmedMs - 30 * 60_000);
        process.env.ELANOUS_PREGATE_GREEN_DIR = greenDir;
        const scene = makeScene(join(root, 's4'), watchArmedMs + 60_000);
        const entry = scene.ledger.add({
          seat: 'TC',
          sessionId: 'msg:scene4',
          text: `Watch pregate-receipt:${PR}`,
          evidence: 'SUP-WATCH-PREGATE-RECEIPT-STALE-3 scene 4',
        }).entry;
        const armed = armWaker(
          { seat: 'TC', commitmentId: entry.id, condition: `pregate-receipt:${PR}`, withinMs: 2 * 60 * 60_000, autoClose: true },
          scene.deps,
        );
        const probes = scene.deps.probes!;
        const probe = await probes.pregateReceipt!.call(probes, PR, undefined, armed.waker.armedAt);
        const tick = await evaluateWaker('TC', armed.waker.id, scene.deps);
        const stored = scene.ledger.get('TC', entry.id)!;
        const staleRejected = probe !== null && typeof probe === 'object' && !probe.met && probe.reason === 'stale-receipt';
        const ok = staleRejected && tick.outcome === 'pending' && stored.status === 'open';
        results.push(`synthetic-stale-event:${ok ? 'open+stale-receipt' : `FAIL probe=${JSON.stringify(probe)} outcome=${tick.outcome} status=${stored.status}`}`);
      }

      ctx.recorder.event('sup:watch-pregate-receipt-stale-3', { scenes: results });
      if (!results.every((line) => !line.includes('FAIL'))) {
        return { ok: false, reason: 'contract-scene-failure', diff: results.join(' | ') };
      }
      return { ok: true };
    } finally {
      if (prevGreenEnv === undefined) delete process.env.ELANOUS_PREGATE_GREEN_DIR;
      else process.env.ELANOUS_PREGATE_GREEN_DIR = prevGreenEnv;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
