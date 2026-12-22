import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, runPolicyConstantsGate } from '../../../../scripts/ratchets/policy-constants.js';
import { shouldAutoCompact } from '../../../compact/auto.js';
import { buildUserConfig, saveUserConfig } from '../../../user-config.js';
import {
  loadChatAutoCompactPolicy,
  type ChatAutoCompactPolicy,
} from '../../../user-config/chat-auto-compact-policy.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'CFG-DEFAULT-AUTOCOMPACT-R2-1';
const exactDefaults: ChatAutoCompactPolicy = { preserveFirstN: 1, preserveLastN: 4, triggerRatio: 0.85 };

function matchesPolicy(actual: ChatAutoCompactPolicy, expected: ChatAutoCompactPolicy): boolean {
  return actual.preserveFirstN === expected.preserveFirstN
    && actual.preserveLastN === expected.preserveLastN
    && actual.triggerRatio === expected.triggerRatio;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Verify auto-compact policy defaults, retired overrides and the persisted working budget',
  async run({ universeRoot, recorder }) {
    const configPath = join(universeRoot, 'synthetic-user-config.json');
    const policy = loadChatAutoCompactPolicy();
    const config = buildUserConfig(configPath);
    const defaults = config.chat.autoCompact;
    recorder.event('config.defaults', { cell, synthetic: true, policy, defaults });

    const messages = [{ role: 'user' as const, content: 'Synthetic conversation turn' }];
    const { maxTokens } = shouldAutoCompact(messages, undefined, defaults);
    // At 80% of the default window, only the smaller working budget crosses the policy threshold.
    const workingBudgetTokens = Math.floor(maxTokens * 0.9);
    const retired: ChatAutoCompactPolicy = { preserveFirstN: 0, preserveLastN: 7, triggerRatio: 0.7 };
    saveUserConfig({
      ...config,
      chat: { ...config.chat, autoCompact: { ...defaults, ...retired, workingBudgetTokens } },
    }, configPath);
    const saved = JSON.parse(readFileSync(configPath, 'utf8')).chat.autoCompact;
    const preferences = buildUserConfig(configPath).chat.autoCompact;
    recorder.event('config.preferences-reloaded', { cell, synthetic: true, preferences });

    const observedTokens = Math.floor(maxTokens * 0.8);
    const defaultDecision = shouldAutoCompact(messages, undefined, defaults, observedTokens);
    const preferenceDecision = shouldAutoCompact(messages, undefined, preferences, observedTokens);
    recorder.event('compact.pressure', { cell, synthetic: true, observedTokens, defaultDecision, preferenceDecision });

    const ratchetMessages: string[] = [];
    const recordRatchet = (message: string) => { ratchetMessages.push(message); };
    const ratchetExitCode = runPolicyConstantsGate({ cwd: ROOT, log: recordRatchet, error: recordRatchet });
    const pass = ratchetExitCode === 0
      && matchesPolicy(policy, exactDefaults)
      && matchesPolicy(defaults, exactDefaults)
      && Object.keys(retired).every(key => !Object.hasOwn(saved, key))
      && saved.workingBudgetTokens === workingBudgetTokens && preferences.workingBudgetTokens === workingBudgetTokens
      && matchesPolicy(preferences, exactDefaults)
      && !defaultDecision.fire && defaultDecision.reason === 'under-threshold'
      && defaultDecision.preserveLastN === exactDefaults.preserveLastN
      && preferenceDecision.maxTokens === workingBudgetTokens
      && preferenceDecision.fire && preferenceDecision.reason === 'threshold-exceeded'
      && preferenceDecision.preserveLastN === exactDefaults.preserveLastN;
    const evidence = { cell, synthetic: true, pass, ratchetExitCode, policy, defaults, saved, preferences, defaultDecision, preferenceDecision };
    recorder.event('done-when', { ...evidence, ratchetMessages });
    return pass ? { ok: true } : { ok: false, diff: JSON.stringify({ ...evidence, ratchetMessages }) };
  },
}];
