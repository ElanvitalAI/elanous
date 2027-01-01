// S: children inherited the parent brain. C: difficulty and subscription pace never reached execution.
// Q: which subscribed brain can do this step? A: tier → pace → brain-door eligibility; failures promote inside this body.
// Observation: brain-observed ledger (consumer includes body/difficulty/task) + agent.brain outcomes.
// Recovery: bounded brain retries before the existing runner surfaces failure to its parent/body scheduler.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { catalogCandidate, liveBrainDoor, type BrainDoor } from '../kit/brain-door/live.js';
import { loadBrainDoorPolicy } from '../kit/brain-door/policy.js';
import { catalogRoute, resolveCatalog } from '../kit/resource-facts/llm-catalog.js';
import { livePayerPace } from '../kit/resource-facts/llm-mix.js';
import type { BrainCandidate } from '../kit/brain-door/door.js';
import { anotherMaker, candidateMaker, type Maker } from '../kit/union-spec/another-maker.js';
import type { LLMProvider } from '../llm.js';

export type Difficulty = 'easy' | 'medium' | 'heavy';
const levels: Difficulty[] = ['easy', 'medium', 'heavy'];
export interface SubagentBrainPolicy {
  levels: Record<Difficulty, string[]>; effort: Record<string, Difficulty>; defaultDifficulty: Difficulty;
  failuresBeforePromotion: number; attemptsMax: number; unknownPace: number;
}
export function loadSubagentBrainPolicy(): SubagentBrainPolicy {
  const y = parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/subagent-brain.yaml'), 'utf8'));
  const bounded = (v: unknown, lo: number, hi: number): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('Invalid subagent brain policy number');
    return Math.min(hi, Math.max(lo, Math.floor(v)));
  };
  if (y?.version !== 1 || !levels.includes(y.default_difficulty) || levels.some(k =>
    !Array.isArray(y.levels?.[k]) || !y.levels[k].length || y.levels[k].some((r: unknown) => typeof r !== 'string' || !r.trim())) ||
    !y.effort || Object.values(y.effort).some(v => !levels.includes(v as Difficulty))) throw new Error('Invalid subagent brain policy');
  return { levels: y.levels, effort: y.effort, defaultDifficulty: y.default_difficulty,
    failuresBeforePromotion: bounded(y.failures_before_promotion, 1, 10), attemptsMax: bounded(y.attempts_max, 1, 10),
    unknownPace: bounded(y.unknown_pace, 0, 10) };
}
export interface SubagentBrainWorld {
  /** Synthetic parent selection; absent means this world has no inherited provider. */
  inheritedProvider?(): LLMProvider | undefined;
  door: Pick<BrainDoor, 'ask' | 'report'>;
  candidate(route: string): BrainCandidate | null;
  pace(payer: string): number | null;
  provider(route: string): { model: string; provider: LLMProvider };
  /** Earlier answers in this collaboration, normalized to subscription payers. */
  avoidProviders?: readonly string[];
}
export function liveSubagentBrainWorld(): SubagentBrainWorld {
  const policy = loadBrainDoorPolicy().policy;
  if (!policy) throw new Error('Brain door policy unavailable');
  return {
    door: liveBrainDoor(), candidate: id => resolveCatalog(id)?.model.status === 'active' ? catalogCandidate(policy, id) : null, pace: livePayerPace,
    provider(id) {
      const route = catalogRoute(id);
      const { getProviderForConfig } = require('../llm.js') as typeof import('../llm.js');
      const { getUserConfig } = require('../user-config.js') as typeof import('../user-config.js');
      const cfg = getUserConfig();
      const model = route.channel === 'acp' ? `${route.provider}:${route.modelId}` : route.modelId;
      const { acpLlmProviderForModel } = require('../llm/acp-llm/route.js') as typeof import('../llm/acp-llm/route.js');
      const provider = route.channel === 'acp' ? acpLlmProviderForModel(model)
        : getProviderForConfig({ ...cfg, llm: (require('../llm/provider-credentials.js') as typeof import('../llm/provider-credentials.js'))
          .llmConfigFor(cfg.llm, route.provider, model) } as typeof cfg, model);
      if (!provider?.available()) throw new Error('Brain provider unavailable');
      return { model, provider };
    },
  };
}

/** One session per child: continuation failures stay on this body and promote its brain before surfacing. */
export class SubagentBrain {
  private failures = 0;
  private tried = new Set<string>();
  readonly difficulty: Difficulty;
  constructor(readonly task: string, effort: unknown, private world: SubagentBrainWorld,
    private policy = loadSubagentBrainPolicy(), private previousMakers?: readonly Maker[]) {
    this.difficulty = policy.effort[String(effort)] ?? policy.defaultDifficulty;
  }
  async run(run: (pick: { model: string; provider: LLMProvider }) => Promise<string>,
    incomplete: (text: string) => boolean, canRetry: () => boolean, continueStep: () => void): Promise<string> {
    for (let attempt = 0; attempt < this.policy.attemptsMax; attempt++) {
      const level = Math.min(levels.length - 1, levels.indexOf(this.difficulty) + Math.floor(this.failures / this.policy.failuresBeforePromotion));
      const ranked = levels.slice(level).flatMap(k => this.policy.levels[k].flatMap(id => {
        const c = this.world.candidate(id);
        const pace = c ? this.world.pace(c.provider) : null;
        return c?.billing === 'subscription' && !this.tried.has(id) ? [{ c, tier: levels.indexOf(k), pace: pace !== null && Number.isFinite(pace) ? pace : this.policy.unknownPace }] : [];
      })).sort((a, b) => a.tier - b.tier || a.pace - b.pace || a.c.id.localeCompare(b.c.id));
      // Unknown makers cannot prove independence when diversity was requested.
      const candidates = ranked.map(x => x.c).filter(c => !this.previousMakers || candidateMaker(c));
      const preferred = this.previousMakers?.length ? anotherMaker(candidates, this.previousMakers) : candidates;
      const avoid = new Set(this.world.avoidProviders?.slice(-1) ?? []);
      const other = avoid.size ? this.world.door.ask({ role: 'subagent', candidates: preferred.filter(c => !avoid.has(c.provider)), quiet: true }) : null;
      let choice = other?.ok ? other : this.world.door.ask({ role: 'subagent', candidates: preferred, quiet: true });
      if (!choice.ok && preferred.length < candidates.length) choice = this.world.door.ask({ role: 'subagent', candidates, quiet: true });
      if (!choice.ok) throw new Error(`Subagent brain unavailable: ${choice.refused}`);
      const picked = ranked.find(x => x.c.id === choice.id);
      debug.log('agent.brain', 'pace', {
        task: this.task, brain: choice.id, provider: choice.provider, difficulty: this.difficulty,
        tier: picked ? levels[picked.tier] : null, pace: picked?.pace ?? this.policy.unknownPace,
        why: `lowest pace (${picked?.pace ?? this.policy.unknownPace}) in ${picked ? levels[picked.tier] : 'unknown'} tier`,
      });
      const consumer = `subagent:${this.difficulty}:${this.task}`;
      const outcome = (ok: boolean, error?: string) => {
        this.world.door.report({ candidate: choice, consumer, result: ok ? { ok: true } : { ok: false, error: error ?? 'incomplete step' } });
        debug.log('agent.brain', 'outcome', { task: this.task, brain: choice.id, body: 'subagent', difficulty: this.difficulty, level: levels.find(k => this.policy.levels[k].includes(choice.id)), ok });
        if (!ok) { this.failures++; this.tried.add(choice.id); }
      };
      try {
        const text = await run(this.world.provider(choice.id));
        const unfinished = incomplete(text);
        outcome(!unfinished);
        if (unfinished && this.failures % this.policy.failuresBeforePromotion === 0 && level < levels.length - 1 && attempt + 1 < this.policy.attemptsMax) {
          continueStep();
          continue;
        }
        return text; // existing encapsulation owns continuation and its conversation history
      } catch (error) {
        outcome(false, String(error));
        // Never replay a step after it issued a tool call; the existing runner surfaces the partial failure.
        if (!canRetry() || attempt + 1 >= this.policy.attemptsMax) throw error;
      }
    }
    throw new Error('Subagent brain attempts exhausted');
  }
}
