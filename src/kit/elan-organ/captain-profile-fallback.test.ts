// CAPTAIN-PROFILE-BRAIN-DOOR step 1 — the hq captain reaches more than one subscription, and every step is a real catalog route.
import { expect, test } from 'bun:test';
import { loadCaptainPolicy } from './captain-decompose.js';
import { catalogRoute } from '../resource-facts/llm-catalog.js';

test('the hq captain chain spans several providers and names only catalog routes', () => {
  const steps = loadCaptainPolicy().profiles.hq!.captain;
  const providers = new Set(steps.map(s => catalogRoute(s.route).provider));
  expect([...providers].sort()).toEqual(['agy', 'claude', 'grok', 'openai-codex']);
});
