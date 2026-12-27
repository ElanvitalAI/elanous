// VERB-WATCH-REAL: real observation + structured condition evaluation for graphs/units/verbs/watch.yaml.
// Evaluates structured trigger-conditions predicates (json-field, file-exists, watch grammar, all/any/not, etc.)
// and maps met / unmet / blocked / unknown outcomes cleanly to verb-watch exits (done | rework | needs-human | failed).
import { readFileSync } from 'node:fs';
import {
  defaultConditionProbes,
  evaluatePredicate,
  parsePredicate,
  type ConditionProbes,
  type Predicate,
} from '../../../src/loops/trigger-conditions.js';

export interface WatchUnitInput {
  readonly ask?: unknown;
  readonly context?: unknown;
  readonly prior?: unknown;
}

export interface WatchUnitOutput {
  readonly outcome: 'done' | 'rework' | 'needs-human' | 'failed';
  readonly result: {
    readonly met: boolean;
    readonly key: string;
    readonly detail: string;
    /** Time the predicate was successfully read, absent when its source is unknown or blocked. */
    readonly lastReadAt?: string;
    readonly blocked?: string;
    readonly unknown?: boolean;
  };
  readonly evidence: Readonly<Record<string, unknown>>;
}

type GraphContext = { graphId: string; input?: WatchUnitInput };

const WATCH_GRAMMAR = /^(?:pr-merged|pregate-receipt|cell-status|seat-idle|file-exists|mail-from):.+$/u;

function resolveWatchPredicate(input: WatchUnitInput): { predicate?: Predicate; onUnmet?: 'rework' | 'needs-human' | 'failed'; sinceIso?: string; error?: string } {
  const ctx = input.context && typeof input.context === 'object' && !Array.isArray(input.context)
    ? (input.context as Record<string, unknown>)
    : {};
  const onUnmet = ctx.onUnmet === 'rework' || ctx.onUnmet === 'needs-human' || ctx.onUnmet === 'failed'
    ? ctx.onUnmet
    : 'failed';
  const sinceIso = typeof ctx.sinceIso === 'string' && ctx.sinceIso.trim() ? ctx.sinceIso.trim() : undefined;

  const rawPredicate = ctx.condition ?? ctx.predicate;
  if (rawPredicate !== undefined) {
    try {
      return { predicate: parsePredicate(rawPredicate, 'context.condition'), onUnmet, sinceIso };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err), onUnmet, sinceIso };
    }
  }

  if (typeof ctx.watch === 'string' && ctx.watch.trim()) {
    return { predicate: { kind: 'watch', watch: ctx.watch.trim() }, onUnmet, sinceIso };
  }

  if (typeof input.ask === 'string') {
    // Task Hand can append completion metadata to a standalone watch request.
    // Keep rejecting multiline prose that is not a completion footer.
    const ask = input.ask.trim().replace(
      /(?:\r?\n[ \t]*(?:[-*][ \t]*)?완료 경계 (?:코드|실물|증거 명령)[ \t]*:[^\r\n]*)+$/u,
      '',
    ).trimEnd();
    if (WATCH_GRAMMAR.test(ask)) return { predicate: { kind: 'watch', watch: ask }, onUnmet, sinceIso };
  }

  return { error: 'verb-watch requires context.condition (structured predicate), context.watch, or watch grammar in ask', onUnmet, sinceIso };
}

/** Evaluate one watch verb unit invocation using real condition probes (injectable for tests/sims). */
export async function watchUnitOutput(
  input: WatchUnitInput,
  probes: ConditionProbes = defaultConditionProbes(),
): Promise<WatchUnitOutput> {
  const observedAt = probes.now().toISOString();
  const resolved = resolveWatchPredicate(input);
  if (!resolved.predicate || resolved.error) {
    const detail = resolved.error ?? 'missing watch predicate';
    return {
      outcome: 'failed',
      result: { met: false, key: '', detail, unknown: true },
      evidence: { method: 'trigger-conditions', observedAt, outcome: 'failed', error: detail },
    };
  }

  try {
    const res = await evaluatePredicate(resolved.predicate, probes, {
      expand: (s) => s,
      sinceIso: resolved.sinceIso ?? observedAt,
    });
    const lastReadAt = !res.blocked && !res.unknown && resolved.predicate.kind === 'json-field' ? probes.now().toISOString() : undefined;
    const evidence: Record<string, unknown> = {
      method: 'trigger-conditions',
      observedAt,
      predicateKind: resolved.predicate.kind,
      met: res.met,
      key: res.key,
      detail: res.evidence,
      ...(res.blocked ? { blocked: res.blocked } : {}),
      ...(res.unknown ? { unknown: true } : {}),
      ...(lastReadAt ? { lastReadAt } : {}),
    };

    if (res.blocked) {
      return {
        outcome: 'needs-human',
        result: { met: false, key: res.key, detail: res.evidence, blocked: res.blocked },
        evidence,
      };
    }
    if (res.unknown) {
      return {
        outcome: 'failed',
        result: { met: false, key: res.key, detail: res.evidence, unknown: true },
        evidence,
      };
    }
    if (res.met) {
      return {
        outcome: 'done',
        result: { met: true, key: res.key, detail: res.evidence, ...(lastReadAt ? { lastReadAt } : {}) },
        evidence,
      };
    }
    return {
      outcome: resolved.onUnmet ?? 'failed',
      result: { met: false, key: res.key, detail: res.evidence, ...(lastReadAt ? { lastReadAt } : {}) },
      evidence,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      outcome: 'failed',
      result: { met: false, key: '', detail, unknown: true },
      evidence: { method: 'trigger-conditions', observedAt, predicateKind: resolved.predicate.kind, error: detail },
    };
  }
}

async function run(): Promise<void> {
  const contextPath = process.env.ELANOUS_GRAPH_CONTEXT;
  if (!contextPath) throw new Error('ELANOUS_GRAPH_CONTEXT is required');
  const context = JSON.parse(readFileSync(contextPath, 'utf8')) as GraphContext;
  if (context.graphId !== 'verb-watch') throw new Error('invalid verb-watch graph context');
  const output = await watchUnitOutput(context.input ?? {});
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

if (import.meta.main) {
  run().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
