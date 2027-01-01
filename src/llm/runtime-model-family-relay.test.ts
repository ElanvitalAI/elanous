import { expect, test } from 'bun:test';
import { isRuntimeLlmModelCompatibleWithProvider } from './runtime-model-family.js';

test('the relay of HQ is a route of its own and belongs to no provider', () => {
  expect(isRuntimeLlmModelCompatibleWithProvider('openrouter', 'hq:codex')).toBe(true);
  expect(isRuntimeLlmModelCompatibleWithProvider('openrouter', 'hq:grok')).toBe(true);
});
