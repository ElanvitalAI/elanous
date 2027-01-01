import { stringify } from 'yaml';
import { loadAloneRules, loadUnionPolicy } from './schema.js';
import type { Topology } from './types.js';

export type QuestionWay = 'sequential' | 'orchestrator-workers' | 'handoff' | 'generator-verifier' | 'group-chat' | 'blackboard';
export interface QuestionPlan { way: QuestionWay; question: string; sides?: string[]; parts?: string[]; stages?: string[]; checks?: string[]; facts?: string[] }

/** Construct data first, then serialize it: caller text is never YAML syntax. */
export function documentFor(input: QuestionPlan): string {
  const { way, question } = input;
  if (typeof question !== 'string' || !question.trim()) throw new Error('A question is missing.');
  const list = (value: unknown, label: string, min = 1): string[] => {
    if (!Array.isArray(value) || value.length < min || value.some(v => typeof v !== 'string' || !v.trim())) throw new Error(`${label} ${min === 2 ? 'need at least two nonempty entries' : 'are missing'}.`);
    return value;
  };
  const p = loadUnionPolicy().limits, alone = loadAloneRules();
  const body = 'reader';
  let topology: Topology;
  switch (way) {
    case 'sequential': topology = { pattern: way, stages: list(input.stages, 'Stages').map(name => ({ name, body })) }; break;
    case 'orchestrator-workers': topology = { pattern: way, map: { body, over: { items: list(input.parts, 'Parts') }, shardSize: 1, maxShards: p.maxShards!.default, prompt: '{shard}' }, reduce: { body, strategy: 'aggregate' } }; break;
    case 'handoff': {
      const parts = list(input.parts, 'Parts');
      topology = { pattern: way, agents: parts.map((scope, i) => ({ name: `member-${i + 1}`, body, scope })), first: 'member-1', maxHandoffs: p.maxHandoffs!.default }; break;
    }
    case 'generator-verifier': topology = { pattern: way, make: { body }, verify: { body: 'checker', checks: list(input.checks, 'Checks') }, maxRounds: p.maxRounds!.default }; break;
    case 'group-chat': {
      const sides = list(input.sides, 'Sides', 2);
      if (sides.length > 3 || new Set(sides).size !== sides.length) throw new Error('Sides need two or three distinct entries.');
      topology = { pattern: way, members: sides.map(name => ({ name, body })), chair: sides[0]!, maxTurns: p.maxTurns!.default, decide: 'Answer the question.' }; break;
    }
    case 'blackboard': topology = { pattern: way, tasks: list(input.parts, 'Parts'), workers: [{ name: 'reader', body }], claimFor: `${p.claimForMs!.default}ms` }; break;
    default: throw new Error('A known way is missing.');
  }
  const facts = input.facts === undefined ? [] : list(input.facts, 'Facts');
  return stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'question-plan' }, spec: {
    goal: facts.length ? `${question}\n\nFacts:\n${facts.join('\n')}` : question,
    scope: { paths: ['.'], risk: 'low' }, bodies: { reader: { needs: { verbs: ['research', 'decide'], level: 'L1' }, only: ['subagent'] }, checker: { needs: { verbs: ['research', 'decide'], level: 'L1' }, only: ['subagent'] } }, topology,
    budgets: { wall: `${Math.min(p.wallMs!.default, Math.max(1, alone.pattern_minutes[way] ?? alone.minutes) * 60000)}ms`, gbHours: p.gbHours!.default, members: p.members!.default, pace: { maxShare: p.maxShare!.default } },
    failure: { retry: p.retry!.default, ladderUp: p.ladderUp!.default }, output: { kind: 'report' },
  } });
}
