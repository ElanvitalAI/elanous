// TRAIN-INFRA-OUTAGE-NOT-PR-STRIKE — Real pickTrain + createLoopBreaker SimKit proof over ctx.universeRoot:
//   - U1 / C1: When >= outage_min_prs PRs fail transient reads with 0 readable PRs during a pick, log `train.infra-outage`
//     on `infra:github` with 0 per-PR strikes, 0 `train.loop-backoff` rows, and 0 loop cards.
//   - C2: The first readable pick after an outage logs `train.infra-recovered` and releases every queued car held only
//     by transient-read backoffs while keeping unrelated backoffs (`pretsc-red`) intact.
//   - E1: Below `outage_min_prs` (no outage marked), a single PR's repeated unreadable keeps its per-PR backoff.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createLoopBreaker } from '../../../land-graph/no-spin/loop-breaker.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { INFRA_SUBJECT } from '../../../land-graph/train/infra-outage.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { fileQueueStore, pickTrain, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SHIPPED_POLICY = readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runInfraOutageScenario(ctx: Parameters<SimWorldScenario['run']>[0]): Promise<SimWorldScenarioOutcome> {
  const policy = parseLandTrainPolicy(SHIPPED_POLICY);
  const minPrs = policy.verify?.outageMinPrs;
  if (!minPrs || policy.intake.window < minPrs) {
    return fail('invalid-policy-outage-threshold', { minPrs, window: policy.intake.window });
  }

  const baseDir = ctx.universeRoot && ctx.universeRoot !== '/nonexistent'
    ? join(ctx.universeRoot, `infra-outage-${ctx.engine}-${ctx.seed}`)
    : mkdtempSync(join(tmpdir(), 'infra-outage-sim-'));
  mkdirSync(baseDir, { recursive: true });
  const cleanup = !ctx.universeRoot || ctx.universeRoot === '/nonexistent';

  try {
    const basePr = 500 + ctx.seed * 20;
    const outagePrs = Array.from({ length: minPrs + 2 }, (_, idx) => basePr + idx + 1);
    const pretscPr = basePr + 10;
    const singlePr = basePr + 11;

    const queueFile = join(baseDir, 'hq-lane.queue');
    const breakerFile = join(baseDir, 'loop-breaker.json');
    const writeQueue = (prs: readonly number[]) => {
      writeFileSync(queueFile, prs.map((pr) => `${pr}|seed-${ctx.seed}`).join('\n') + '\n');
    };
    writeQueue(outagePrs);

    const backing = fileQueueStore(queueFile);
    const queue = {
      read: () => backing.read(),
      take: (prs: readonly number[]) => {
        backing.transact((before) => before.split('\n').filter((raw) => {
          const id = Number(raw.split('|')[0]?.trim());
          return !prs.includes(id);
        }).join('\n'));
      },
      requeue: (lines: readonly QueueLine[]) => {
        if (!lines.length) return;
        const head = lines.map((l) => `${l.pr}|${l.note.replace(/\n/g, ' ')}`).join('\n');
        backing.transact((before) => `${head}\n${before}`);
      },
    };

    const repeatN = 2;
    const loopPolicy = {
      repeatN,
      backoffBaseSec: 60,
      backoffMaxSec: 960,
      resetAfterSec: 3600,
      cardOwner: 'TRAIN-MANAGER',
    };
    const breaker = createLoopBreaker(() => loopPolicy, { file: breakerFile });

    let nowMs = 1_000_000 + ctx.seed * 10_000;
    const ledger: Record<string, unknown>[] = [];
    const cards: Array<{ to: string; body: string; subject: string }> = [];
    let transientSet = new Set<number>(outagePrs);
    let readableSet = new Set<number>();

    const makeCar = (pr: number): Car => ({
      pr,
      head: pr.toString(16).padStart(40, 'a'),
      files: [`src/land-graph/train/sim-${pr}.ts`],
      changedLines: 10,
      priorRefusals: 0,
      receipt: 'GREEN',
    });

    const deps: ServeDeps = {
      queue,
      breaker,
      now: () => nowMs,
      ledger: (row) => ledger.push(row),
      card: (to, body, subject) => cards.push({ to, body, subject }),
      loopOwner: () => loopPolicy.cardOwner,
      wait: async () => {},
      runTrain: async () => emptyTrainResult(),
      resolve: async (prs) => {
        const cars: Car[] = [];
        const skipped: { pr: number; why: string; transient?: boolean }[] = [];
        for (const pr of prs) {
          if (transientSet.has(pr)) skipped.push({ pr, why: 'pr unreadable', transient: true });
          else if (readableSet.has(pr)) cars.push(makeCar(pr));
        }
        return { cars, skipped };
      },
    };

    // Phase 1 (C1 + U1): Repeated picks while all queued PRs fail transient reads.
    for (let tick = 0; tick < repeatN + 1; tick++) {
      const picked = await pickTrain(deps, policy, new Set(), new Set());
      if (picked.length !== 0) return fail('unexpected-board-during-outage', { tick, picked });
      nowMs += 5_000;
    }

    const outageRows = ledger.filter((r) => r.event === 'train.infra-outage');
    const backoffRows = ledger.filter((r) => r.event === 'train.loop-backoff');
    if (outageRows.length === 0 || !breaker.get(INFRA_SUBJECT)) {
      return fail('outage-not-recorded', { outageRows, infraSubject: breaker.get(INFRA_SUBJECT) });
    }
    if (backoffRows.length !== 0 || cards.length !== 0 || outagePrs.some((pr) => breaker.get(`car:${pr}`) !== undefined)) {
      return fail('pr-struck-during-outage', { backoffRows, cards });
    }

    // Phase 2 (C2): Recovery when a PR reads cleanly -> release prior transient-read backoffs, preserve pretsc-red.
    const preStruckA = outagePrs[0]!;
    const preStruckB = outagePrs[1]!;
    for (let i = 0; i < repeatN; i++) {
      breaker.strike(`car:${preStruckA}`, 'intake-skip: pr unreadable', nowMs);
      breaker.strike(`car:${preStruckB}`, 'reboard-wait: Pull request commit could not be verified', nowMs);
      breaker.strike(`car:${pretscPr}`, 'pretsc-red', nowMs);
    }
    writeQueue([...outagePrs, pretscPr]);
    readableSet = new Set([outagePrs[2]!]);
    transientSet = new Set();

    const recoveredPick = await pickTrain(deps, policy, new Set(), new Set());
    if (recoveredPick.map((c) => c.pr).includes(outagePrs[2]!) !== true) {
      return fail('readable-pr-did-not-board', { recoveredPick });
    }
    const recoveredRows = ledger.filter((r) => r.event === 'train.infra-recovered');
    if (recoveredRows.length !== 1 || breaker.get(INFRA_SUBJECT) !== undefined) {
      return fail('recovery-not-recorded-or-subject-not-cleared', { recoveredRows, infra: breaker.get(INFRA_SUBJECT) });
    }
    if (breaker.blockedUntil(`car:${preStruckA}`, nowMs) !== 0 || breaker.blockedUntil(`car:${preStruckB}`, nowMs) !== 0) {
      return fail('transient-backoff-not-released', {
        a: breaker.get(`car:${preStruckA}`),
        b: breaker.get(`car:${preStruckB}`),
      });
    }
    if (breaker.blockedUntil(`car:${pretscPr}`, nowMs) === 0) {
      return fail('non-transient-backoff-cleared', { pretsc: breaker.get(`car:${pretscPr}`) });
    }

    // Phase 3 (E1): Below outage_min_prs (single PR failing repeatedly while no outage marked) keeps its backoff.
    const outageCountBeforeEdge = ledger.filter((r) => r.event === 'train.infra-outage').length;
    writeQueue([singlePr]);
    transientSet = new Set([singlePr]);
    readableSet = new Set();
    for (let i = 0; i < repeatN; i++) {
      await pickTrain(deps, policy, new Set(), new Set());
      nowMs += 1_000;
    }
    if (ledger.filter((r) => r.event === 'train.infra-outage').length !== outageCountBeforeEdge) {
      return fail('single-pr-false-outage', { ledger });
    }
    const finalCardCount = cards.slice().length;
    if (breaker.blockedUntil(`car:${singlePr}`, nowMs) === 0 || finalCardCount !== 1) {
      return fail('single-pr-lost-backoff-or-card', { entry: breaker.get(`car:${singlePr}`), cards });
    }

    ctx.recorder.event('infra-outage-not-pr-strike', {
      outageEvents: outageRows.length,
      recoveredCount: (recoveredRows[0]?.released as number[] | undefined)?.length ?? 0,
      singlePrCardCount: finalCardCount,
    });

    return { ok: true };
  } finally {
    if (cleanup) rmSync(baseDir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRAIN-INFRA-OUTAGE-NOT-PR-STRIKE',
    title: 'GitHub outage records one infra-outage with zero PR strikes and releases transient-read backoffs on recovery',
    run: runInfraOutageScenario,
  },
];
