import { describe, expect, test } from 'bun:test';
import * as facade from './role-llm.js';
import * as selection from './role-voice-selection.js';

describe('voice selection split public compatibility', () => {
  test('facade preserves the original selection functions', () => {
    expect(facade.voiceStepSelect).toBe(selection.voiceStepSelect);
    expect(facade.voiceStepSkip).toBe(selection.voiceStepSkip);
    expect(facade.liveVoiceSample).toBe(selection.liveVoiceSample);
  });
  test('subscription route remains fail-closed on missing account sample', () => {
    const step = { id: 'codex', provider: 'openai-codex', model: 'm', pay: 'subscription_only' as const, accounts: ['a'] };
    const condition = { fullAt: 'full', maxAgeMin: 5 }; // 출처: #42705 · synthetic freshness window for missing-sample fixture, not an operational limit
    const sample = { levels: {}, at: null };
    expect(selection.voiceStepSkip(step, condition, sample, 1000, ['available', 'full'])).not.toBeNull();
    expect(facade.voiceStepSelect(step, condition, sample, 1000, ['available', 'full'])).toEqual(selection.voiceStepSelect(step, condition, sample, 1000, ['available', 'full']));
  });
});
