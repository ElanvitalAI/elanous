import { expect, test } from 'bun:test';
import { anotherMaker, answeredMaker, candidateMaker } from './another-maker.js';
import type { BrainCandidate } from '../brain-door/door.js';

const candidate = (provider: string, family: string): BrainCandidate => ({ id: provider, provider, family, billing: 'subscription', accounts: [], model: '', signin: null });
test('preference counts actual maker not account and falls back to least represented', () => {
  const rows = [candidate('agy', 'claude'), candidate('agy', 'gemini'), candidate('codex', 'gpt')];
  expect(rows.map(candidateMaker)).toEqual(['claude', 'gemini', 'codex']);
  expect(anotherMaker(rows, ['claude']).map(candidateMaker)).toEqual(['gemini', 'codex']);
  expect(anotherMaker(rows, ['claude', 'gemini', 'codex', 'claude']).map(candidateMaker)).toEqual(['gemini', 'codex']);
  expect(answeredMaker({ provider: 'openai-codex', model: null })).toBe('codex');
});
