import type { BrainCandidate } from '../brain-door/door.js';
import type { AnsweredBrain } from '../../agent/types.js';
import { resolveCatalog } from '../resource-facts/llm-catalog.js';

export type Maker = 'codex' | 'claude' | 'gemini' | 'grok';
/** Catalog family describes the maker, not the subscription account serving it. */
export function makerOf(family?: string, provider?: string): Maker | undefined {
  if (family === 'gpt' || family === 'codex') return 'codex';
  if (family === 'claude') return 'claude';
  if (family === 'gemini') return 'gemini';
  if (family === 'grok') return 'grok';
  if (family) return undefined;
  if (provider === 'openai-codex' || provider === 'codex') return 'codex';
  if (provider === 'claude') return 'claude';
  if (provider === 'gemini') return 'gemini';
  if (provider === 'grok') return 'grok';
  return undefined;
}
export function candidateMaker(c: BrainCandidate): Maker | undefined { return makerOf(c.family, c.provider); }
export function answeredMaker(answer?: AnsweredBrain): Maker | undefined {
  if (!answer) return undefined;
  let family: string | undefined;
  try { family = answer.model ? resolveCatalog(answer.model)?.model.family : undefined; } catch { /* unknown */ }
  return makerOf(family, answer.provider);
}
/** Prefer the least represented maker, including an unseen one, without naming a route. */
export function anotherMaker(candidates: readonly BrainCandidate[], previous: readonly Maker[]): BrainCandidate[] {
  if (!previous.length) return [...candidates];
  const count = (c: BrainCandidate) => { const maker = candidateMaker(c); return maker ? previous.filter(m => m === maker).length : Infinity; };
  const least = Math.min(...candidates.map(count));
  return candidates.filter(c => count(c) === least);
}

import { liveSubagentBrainWorld, type SubagentBrainWorld } from '../../agent/brain.js';
import { liveBrainDoor, usageOf } from '../brain-door/live.js';

/** Translate observed answering providers to the payer names used by the brain door. */
export function anotherProviderWorld(answered: readonly string[], world?: SubagentBrainWorld): SubagentBrainWorld {
  const brain = world ?? liveSubagentBrainWorld();
  const policy = liveBrainDoor().policy().policy;
  return { ...brain, avoidProviders: answered.map(provider => policy ? usageOf(policy, provider) : provider) };
}
