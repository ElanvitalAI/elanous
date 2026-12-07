import { expect, test } from 'bun:test';
import * as facade from '../llm.js';
import * as toolWire from './openai-tool-wire.js';

type OpenAIToolWire = Pick<typeof facade, 'toOpenAITools' | 'toCodexResponsesTools' | 'toChatToolChoice' | 'toResponsesToolChoice'>;

test('the LLM facade exposes the same tool serializers as the standalone wire module', () => {
  const wire: OpenAIToolWire = toolWire;
  expect(facade.toOpenAITools).toBe(wire.toOpenAITools);
  expect(facade.toCodexResponsesTools).toBe(wire.toCodexResponsesTools);
  expect(facade.toChatToolChoice).toBe(wire.toChatToolChoice);
  expect(facade.toResponsesToolChoice).toBe(wire.toResponsesToolChoice);
});
