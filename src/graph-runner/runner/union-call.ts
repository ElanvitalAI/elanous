import type { QuestionWay } from '../../kit/union-spec/from-question.js';

const WAYS: ReadonlySet<string> = new Set<QuestionWay>([
  'sequential', 'orchestrator-workers', 'handoff', 'generator-verifier', 'group-chat', 'blackboard',
]);

export const isUnionCall = (call: string | undefined): boolean => typeof call === 'string' && call.startsWith('union:');

/** Validate a weave Union call before constructing or running a unit. */
export function parseUnionCall(call: string): { way: QuestionWay; major: 1 } {
  const match = /^union:([a-z][a-z0-9-]*)@\^?1$/u.exec(call);
  if (!match || !WAYS.has(match[1]!)) {
    throw new Error(`union unit refused: ${call} — expected union:<one of sequential, orchestrator-workers, handoff, generator-verifier, group-chat, blackboard>@^1`);
  }
  return { way: match[1] as QuestionWay, major: 1 };
}
