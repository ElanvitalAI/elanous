import { parseUnionSpec } from './schema.js';
import { choosePattern, type PatternFacts } from './choose.js';
import { runPattern, type PatternPorts, type PatternRecord } from './run.js';
import type { UnionSpec } from './types.js';

export interface UnionDocumentResult {
  spec: UnionSpec;
  plan: { pattern: string; reason: string };
  record: PatternRecord;
}

const reasons: Record<string, string> = {
  sequential: 'The steps have a fixed order.',
  pipeline: 'The steps have a fixed order.',
  'orchestrator-workers': 'Independent parts can be delegated.',
  'map-reduce': 'Independent parts can be delegated.',
  handoff: 'Another expert needs to take over.',
  'generator-verifier': 'A clear pass test can check the result.',
  'group-chat': 'Competing explanations need discussion.',
  blackboard: 'Workers coordinate through shared tasks.',
};

export function patternPlan(spec: UnionSpec): { pattern: string; reason: string } {
  const pattern = spec.spec.topology.pattern;
  return { pattern, reason: reasons[pattern] ?? 'The declared pattern is bounded by the Union contract.' };
}

/** Parse and execute the one Union document used by CLI, chat, harness and weave. */
export async function runUnionDocument(document: string | UnionSpec, ports: PatternPorts): Promise<UnionDocumentResult> {
  const parsed = typeof document === 'string' ? parseUnionSpec(document) : document;
  if (Array.isArray(parsed)) throw new Error(parsed.map(row => `${row.path}: ${row.message}`).join('; '));
  const record = await runPattern(parsed, ports);
  return { spec: parsed, plan: patternPlan(parsed), record };
}

export function chooseUnionPlan(job: string): { pattern: string; reason: string; facts: PatternFacts } {
  const text = job.toLowerCase();
  const facts: PatternFacts = {
    fixedOrder: /then|after|pipeline|sequence|first .* then/.test(text),
    clearPassTest: /verify|test|check|pass|green/.test(text),
    independentParts: /parallel|independent|each|fan.?out|parts/.test(text),
    needsExpert: /handoff|expert|specialist|take over/.test(text),
    competingExplanations: /debate|discuss|opinions|alternatives/.test(text),
    sharedBoard: /board|shared tasks|coordinate|blackboard/.test(text),
  };
  return { ...choosePattern(facts), facts };
}
