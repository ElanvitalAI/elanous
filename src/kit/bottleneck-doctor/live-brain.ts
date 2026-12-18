// Brain routing for ambiguous doctor diagnoses.
import { agentVoiceLlm, loopVoicePolicy } from '../../loop-agent/role-llm.js';
import { loadBrainFamilies, liveRouteLookup } from '../elan-organ/brain.js';
import type { Candidate } from './index.js';
import type { Config } from './live-policy.js';

export async function brain(config: Config, grade: string, options: readonly Candidate[]): Promise<string | null> {
  const policy = loopVoicePolicy();
  const families = loadBrainFamilies();
  const routeOf = liveRouteLookup();
  const steps = (policy.grades[grade] ?? []).filter(step => {
    const route = routeOf(step.replace(/^route:/u, '').split('@')[0] ?? '');
    return route && Object.hasOwn(families, route.provider);
  });
  if (!steps.length) return null;
  const { llm } = agentVoiceLlm({ id: 'bottleneck-doctor', voice: { model: grade, role: 'coordinator' } },
    { site: 'bottleneck-doctor', purpose: 'brain', declaredModelOnly: true, timeoutMs: config.policy.brain_timeout_ms },
    undefined, { ...policy, brainGradeOverrides: {}, grades: { [grade]: steps }, steps: [] });
  const reply = await llm?.complete('Choose the best supported cause. Return only its cause_key. The supplied options are the only permitted choices.', JSON.stringify(options));
  return reply?.text.trim() ?? null;
}
