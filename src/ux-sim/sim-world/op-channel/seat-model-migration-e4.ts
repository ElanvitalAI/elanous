import { clearSessionTierOverride, getSessionTierOverride } from '../../../model-tier/session-override.js';
import { applyNextTuiModelTier, parseNextTuiModelCommand, restoreSeatTier } from '../../../tui/slash/model.js';
import type { SimWorldScenario } from '../types.js';

const choices = [
  { command: '/model deep', tier: 'best', choice: 'deep' },
  { command: '/model fast', tier: 'budget', choice: 'fast' },
  { command: '/model normal', tier: 'balanced', choice: 'normal' },
  { command: '/model 깊음', tier: 'best', choice: 'deep' },
  { command: '/model 빠름', tier: 'budget', choice: 'fast' },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-SEAT-MODEL-MIGRATION-E4',
  title: 'A synthetic model command survives an OP seat migration',
  async run({ universeRoot, seed, recorder }) {
    const expected = choices[((seed - 1) % choices.length + choices.length) % choices.length]!;
    const seat = 'OP';
    const before = 'seat-model-migration-e4-before';
    const after = 'seat-model-migration-e4-after';
    const location = { seat, root: universeRoot };
    try {
      recorder.event('seat-model:command', { seat, command: expected.command });
      const parsed = parseNextTuiModelCommand(expected.command);
      if (parsed.kind !== 'tier' || parsed.tier !== expected.tier || parsed.choice !== expected.choice) {
        return { ok: false, reason: 'command-mismatch', diff: `${expected.command}: expected ${expected.tier}/${expected.choice}, got ${JSON.stringify(parsed)}` };
      }
      applyNextTuiModelTier(before, parsed.tier, parsed.choice, { ...location, now: new Date(0) });

      // The replacement session has empty memory and uses the same seat state.
      clearSessionTierOverride(before);
      recorder.event('seat-model:migration', { seat });
      const restored = restoreSeatTier(after, location);
      const tier = getSessionTierOverride(after)?.llm;
      if (restored?.seat !== seat || restored.choice !== expected.choice || restored.tier !== expected.tier || tier !== expected.tier) {
        return { ok: false, reason: 'lost-on-migration', diff: `Expected ${seat}/${expected.choice}/${expected.tier}, got ${JSON.stringify(restored)} with session tier ${tier}` };
      }
      recorder.event('seat-model:restored', { seat: restored.seat, choice: restored.choice, tier });
      return { ok: true };
    } finally {
      clearSessionTierOverride(before);
      clearSessionTierOverride(after);
    }
  },
}];
