import { loadAloneRules, type AloneRules } from './schema.js';
import type { UnionSpec } from './types.js';

/** Explicit facts, not an inference from a prompt or a model call. */
export interface PatternFacts {
  fixedOrder?: boolean;
  clearPassTest?: boolean;
  independentParts?: boolean;
  needsExpert?: boolean;
  competingExplanations?: boolean;
  sharedBoard?: boolean;
}
export function choosePattern(facts: PatternFacts): { pattern: string; reason: string } {
  if (facts.fixedOrder) return { pattern: 'sequential', reason: 'The steps have a fixed order.' };
  if (facts.clearPassTest) return { pattern: 'generator-verifier', reason: 'A clear pass test can check the result.' };
  if (facts.independentParts) return { pattern: 'orchestrator-workers', reason: 'Independent parts can be delegated.' };
  if (facts.needsExpert) return { pattern: 'handoff', reason: 'Another expert needs to take over.' };
  if (facts.competingExplanations) return { pattern: 'group-chat', reason: 'Competing explanations need discussion.' };
  if (facts.sharedBoard) return { pattern: 'blackboard', reason: 'Workers coordinate through shared tasks.' };
  return ALONE;
}

// ALONE-WHEN-ONE-CAN-READ-IT. S: chat and the plan door choose one of six patterns. C: on 12-29 one model alone was as right as a pattern and sooner done: with short questions, with 47 files, and with 320 files too
// when it took them in pieces, one after the other (13 min, 304 of 320 right; the pattern about 34 min, 310 of 320, most of it waiting for seats). Q: when is a pattern worth it?
// A: three steps. Up to `files` files: alone, in one go. More: alone in pieces, one after the other. All pieces at once only when it is needed soon and so many bodies can start now. A person's own choice always goes.
// Observe = `why` and `expected` in the answer of the door · judge = `worthIt` · recover = the one who asked does the work alone, and the refusal says how.
export const ALONE = { pattern: 'alone', reason: 'One reading is enough; one model answers it alone.' } as const;
export const IN_TURN = { pattern: 'in-turn', reason: 'Too much for one reading: one body takes it in pieces, one after the other.' } as const;
export const DIVIDES: readonly string[] = ['orchestrator-workers', 'map-reduce', 'blackboard'];
export const WHYS = ['person-chose', 'too-much-for-one', 'needed-soon', 'costly-decision', 'may-be-taken-over'] as const;
export type Why = (typeof WHYS)[number];
const FITS: Record<Exclude<Why, 'person-chose'>, readonly string[]> = {
  'too-much-for-one': DIVIDES,
  'needed-soon': DIVIDES,
  'costly-decision': ['generator-verifier', 'group-chat'],
  'may-be-taken-over': ['sequential', 'pipeline', 'handoff', 'blackboard'],
};
const SAME: Record<string, string> = { pipeline: 'sequential', 'map-reduce': 'orchestrator-workers' };

/** What a person reads before a pattern starts: both times as they were measured for a short question. */
export function expectedTime(pattern: string, rules: AloneRules = loadAloneRules()): string {
  const m = rules.pattern_minutes[SAME[pattern] ?? pattern];
  return `Alone about ${rules.minutes} min${m ? `; this way about ${m} min` : '; this way was not measured yet'} (measured with short questions).`;
}
/** What is done instead of a pattern: everything in one go, or piece by piece. */
export interface Instead { readonly do: 'alone' | 'in-turn'; readonly why: string }
/** null = start it. `files` counts the files in the scope of the document; `room` = bodies that could start now, asked only when it matters. */
export function worthIt(spec: UnionSpec, why: unknown, files: (paths: readonly string[]) => number, room: () => number, rules: AloneRules = loadAloneRules(), decision?: unknown): Instead | null {
  const pattern = spec.spec.topology.pattern, reason = WHYS.find(w => w === why), alone = (text: string): Instead => ({ do: 'alone', why: `${text} Do it alone. ${expectedTime(pattern, rules)}` });
  if (!reason) return alone(`no reason was given for a pattern (why: ${WHYS.join(', ')}).`);
  if (reason === 'person-chose') return null;
  if (!FITS[reason].includes(pattern)) return alone(`${pattern} does not help with «${reason}» (${FITS[reason].join(', ')} do).`);
  const n = files(spec.spec.scope?.paths ?? []);
  // This zero-file decision exception is not measured; it only makes a second view worth offering.
  if (reason === 'costly-decision' && n === 0) {
    const d = decision && typeof decision === 'object' ? decision as Record<string, unknown> : {};
    const sides = Array.isArray(d.sides) ? d.sides.filter((s): s is string => typeof s === 'string' && !!s.trim()).map(s => s.trim().toLowerCase()) : [];
    if (new Set(sides).size < 2) return alone('two distinct named viable sides are missing.');
    if (d.undo !== 'hard') return alone('the decision is not established as hard to undo.');
    if (d.harm !== 'costly') return alone('a costly mistake is not established.');
    return null;
  }
  // The size counts for every reason: with a small scope a second body that checks found the same faults as one model alone, and a lone model that was cut was sooner done from the beginning (12-29).
  if (n < rules.files) return alone(`the scope holds ${n} files, and one model reads fewer than ${rules.files} alone, as well and sooner. A person may still ask for it (why: person-chose).`);
  const inTurn = (text: string): Instead => ({ do: 'in-turn', why: `${text} Cut the files into pieces of about ${rules.piece} and give each piece to one body, one after the other; then put the answers together.` });
  if (reason === 'too-much-for-one') return inTurn('it is too much for one reading, and not said to be needed soon.');
  if (reason !== 'needed-soon') return null;
  const free = room();
  return free >= rules.room ? null : inTurn(`${free} bodies could start now, and at once is sooner only from ${rules.room} on.`);
}
