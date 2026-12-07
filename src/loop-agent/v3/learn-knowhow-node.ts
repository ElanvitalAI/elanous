/**
 * KNOWHOW-SWEEP-INTO-LEARN-NODE (0.4.3 P2) —
 * Absorbs `src/knowhow/promotion-sweep.ts` into the v3 `learn-knowhow` node so recurring
 * lessons (≥ threshold, default 3) go through the check ladder before pack promotion inside
 * the loop-agent v3 `learn-knowhow` execution step (standalone sweep execution = 0).
 */
import type { InProcessHandler } from '../../graph-runner/in-process-registry.js';
import { readClauses, type KnowhowClause } from '../../knowhow/clauses.js';
import type { CheckRung } from '../../lessons/promotion-ladder.js';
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
  readonly checks: ReadonlyArray<{ readonly lessonId: string; readonly rung: CheckRung }>;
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

/** Compatibility entry point for the live sweep. */
export function promoteRecurringLessons(
  opts: Omit<LearnKnowhowNodeInput, 'dryRun'> = {},
): LessonPromotionSweepResult {
  const { scanned, promoted, clauses, checks } = runLearnKnowhowNode(opts);
  return { scanned, promoted, clauses, checks };
}

/** Route recurring candidates to the first unassessed check, or publish pack advice. */
export function runLearnKnowhowNode(input: LearnKnowhowNodeInput = {}): LearnKnowhowNodeResult {
  const ledger = new LessonLedger({ stateDir: input.stateDir, now: input.now });
  const threshold = input.threshold ?? 3; // 내부 문서 `RFC-ONE-RUNTIME`
  const dryRun = input.dryRun === true;
  const candidates = ledger.candidates();
  const checks: Array<{ lessonId: string; rung: CheckRung }> = [];
  const clauses: LessonPromotionClause[] = [];
  const eligible: Array<{ lessonId: string; occurrences: number }> = [];
  for (const candidate of candidates) {
    if (candidate.occurrence_count < threshold) continue;
    const rung = ledger.nextPromotionCheck(candidate.id);
    if (rung) {
      checks.push({ lessonId: candidate.id, rung });
    } else if (dryRun) {
      eligible.push({ lessonId: candidate.id, occurrences: candidate.occurrence_count });
    } else {
      const { clause, duplicate } = ledger.promoteToKnowhow(candidate.id, {
        by: input.by ?? 'learn-knowhow',
        threshold,
      });
      clauses.push({ lessonId: candidate.id, clauseId: clause.id, duplicate });
    }
  }
  return {
    dryRun, threshold, scanned: candidates.length, checks, clauses,
    promoted: clauses.filter(c => !c.duplicate).length,
    ...(dryRun ? { eligible } : {}),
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
        checks: result.checks,
      },
    };
  };
}

/** Single canonical clause reader (replaces duplicate `src/knowhow/pack.ts` reader paths). */
export function readPromotedKnowhowClauses(stateDir: string): KnowhowClause[] {
  return readClauses(stateDir);
}
