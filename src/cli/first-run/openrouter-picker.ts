import picks from '../../../catalog/models/openrouter/onboarding-picks.json';
import { parseMenuAnswer } from '../../onboarding/menu-answer.js';

export interface OpenRouterPick { id: string; label: string; family: string }
export const SOLAR_DEMO_PRESET_ID = 'solar-demo';

/** The Solar profile is one onboarding choice; its two models are assigned by role. */
export const OPENROUTER_ONBOARDING_CHOICES: readonly OpenRouterPick[] = picks.models
  .concat([{ id: SOLAR_DEMO_PRESET_ID, label: 'Solar 데모 프리셋 (Pro 4 / Mini 4)', family: 'Solar' }]);

/** SUB-ONBOARDING-ZERO-FRICTION (대표 12-03 18:2x) — OpenRouter is pay-as-you-go: an empty answer never picks a model for the
 *  person. It asks again; after `maxMisses` answers that pick nothing it returns null (the caller saves no model). */
export async function pickOpenRouterModel(ask: (prompt: string) => Promise<string>, maxMisses = 3): Promise<OpenRouterPick | null> {
  const choices = OPENROUTER_ONBOARDING_CHOICES;
  for (let miss = 0; miss < maxMisses; miss++) {
    const menu = choices.map((model, index) => `${index + 1} ${model.label}`).join(' · ');
    const parsed = parseMenuAnswer(await ask(`OpenRouter model, billed per use (${menu}; type a number): `), choices);
    if (parsed.kind === 'chosen') return parsed.provider;
  }
  return null;
}
