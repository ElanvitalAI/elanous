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
  return { pattern: 'orchestrator-workers', reason: 'The facts are unclear; delegate bounded parts.' };
}
