/**
 * KNOWHOW-SWEEP-INTO-LEARN-NODE (0.4.3 P2) —
 * Absorbs `src/knowhow/promotion-sweep.ts` into the v3 `learn-knowhow` node so recurring
 * lessons (≥ threshold, default 3) are promoted to `knowhow/clauses.json` directly inside
 * the loop-agent v3 `learn-knowhow` execution step (standalone sweep execution = 0).
 */
import type { InProcessHandler } from '../../graph-runner/in-process-registry.js';
import { readClauses, type KnowhowClause } from '../../knowhow/clauses.js';
import { LessonLedger } from '../../lessons/lesson-ledger.js';

export interface LessonPromotionClause {
  readonly lessonId: string;
  readonly clauseId: string;
  readonly duplicate: boolean;
}

export interface LessonPromotionSweepResult {
  readonly scanned: number;
  readonly promoted: number;
  readonly clauses: LessonPromotionClause[];
}

export interface LearnKnowhowNodeInput {
  readonly stateDir?: string;
  readonly threshold?: number;
  readonly now?: () => Date;
  readonly by?: string;
  readonly dryRun?: boolean;
}

export interface LearnKnowhowNodeResult extends LessonPromotionSweepResult {
  readonly dryRun: boolean;
  readonly threshold: number;
  readonly eligible?: ReadonlyArray<{ readonly lessonId: string; readonly occurrences: number }>;
}

/** Promote every candidate lesson with `occurrence_count >= threshold` (default 3) into `knowhow/clauses.json`.
 *  Idempotent: re-running yields `promoted: 0` and 0 duplicates. */
export function promoteRecurringLessons(
  opts: { readonly stateDir?: string; readonly threshold?: number; readonly now?: () => Date; readonly by?: string } = {},
): LessonPromotionSweepResult {
  const ledger = new LessonLedger({ stateDir: opts.stateDir, now: opts.now });
  const threshold = opts.threshold ?? 3; // 출처: 내부 문서 `RFC-ONE-RUNTIME` (3 occurrences → 1 knowhow clause)
  const clauses: LessonPromotionClause[] = [];
  const candidates = ledger.candidates();
  for (const candidate of candidates) {
    if (candidate.occurrence_count < threshold) continue;
    const { clause, duplicate } = ledger.promoteToKnowhow(candidate.id, {
      by: opts.by ?? 'learn-knowhow',
      threshold,
    });
    clauses.push({ lessonId: candidate.id, clauseId: clause.id, duplicate });
  }
  return {
    scanned: candidates.length,
    promoted: clauses.filter((c) => !c.duplicate).length,
    clauses,
  };
}

/** Execute the v3 `learn-knowhow` node promotion step (supports dry-run inspection without writing). */
export function runLearnKnowhowNode(input: LearnKnowhowNodeInput = {}): LearnKnowhowNodeResult {
  const threshold = input.threshold ?? 3; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
  if (input.dryRun) {
    const ledger = new LessonLedger({ stateDir: input.stateDir, now: input.now });
    const candidates = ledger.candidates();
    const eligible = candidates
      .filter((c) => c.occurrence_count >= threshold)
      .map((c) => ({ lessonId: c.id, occurrences: c.occurrence_count }));
    return {
      dryRun: true,
      threshold,
      scanned: candidates.length,
      promoted: 0,
      clauses: [],
      eligible,
    };
  }
  const sweep = promoteRecurringLessons(input);
  return {
    dryRun: false,
    threshold,
    ...sweep,
  };
}

/** Graph-runner in-process handler for `handler:learn-knowhow`. */
export function createLearnKnowhowNodeHandler(
  defaults: Pick<LearnKnowhowNodeInput, 'stateDir' | 'threshold' | 'now' | 'by'> = {},
): InProcessHandler {
  return (context) => {
    const raw = context.input && typeof context.input === 'object' && !Array.isArray(context.input)
      ? (context.input as Record<string, unknown>)
      : {};
    const stateDir = typeof raw.stateDir === 'string' ? raw.stateDir : defaults.stateDir;
    const threshold = typeof raw.threshold === 'number' && Number.isFinite(raw.threshold) ? raw.threshold : defaults.threshold;
    const dryRun = raw.dryRun === true;
    const result = runLearnKnowhowNode({
      ...(stateDir ? { stateDir } : {}),
      ...(threshold !== undefined ? { threshold } : {}),
      ...(defaults.now ? { now: defaults.now } : {}),
      ...(defaults.by ? { by: defaults.by } : {}),
      dryRun,
    });
    return {
      ok: true,
      outcome: 'ok',
      result,
      evidence: {
        scanned: result.scanned,
        promoted: result.promoted,
        dryRun: result.dryRun,
      },
    };
  };
}

/** Single canonical clause reader (replaces duplicate `src/knowhow/pack.ts` reader paths). */
export function readPromotedKnowhowClauses(stateDir: string): KnowhowClause[] {
  return readClauses(stateDir);
}
