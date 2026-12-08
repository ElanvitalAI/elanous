import { expect, test } from 'bun:test';
import { modelFor, lintRoles } from '../../../src/kit/resource-facts/llm-roles.js';
import { readLlmPackRaw } from '../../../src/kit/resource-facts/llm-pack.js';

test('live role policy pack includes roles.yaml', () => {
  const pack = readLlmPackRaw();
  expect(pack.errors).toEqual([]);
  expect(pack.raw?.roles?.roles).toBeArray();
});

const chains = {
  apex: ['route:sol-default', 'route:terra-default', 'route:claude-acp', 'route:gemini-acp', 'route:grok'],
  high: ['route:terra-default', 'route:claude-acp', 'route:gemini-acp', 'route:grok'],
  base: ['route:luna-default', 'route:luna-openrouter'],
} as const;

for (const [grade, actors] of Object.entries({
  apex: ['OP', 'COS', 'GUARDIAN'],
  high: ['TRAIN-MANAGER', 'JUDGE-BUTLER', 'DSP', 'RUN-DOCTOR', 'BRD', 'RELEASE-ROCKET'],
  base: ['RAIL-CANARY', 'ADMIN', 'MEMORY-STEWARD', 'GATE-DESK'],
}) as [keyof typeof chains, string[]][]) {
  for (const actor of actors) {
    test(`${actor} resolves to ${grade} brain chain`, () => {
      const model = modelFor(actor, 'subscription');
      expect(model).not.toBeNull();
      expect(model!.tier).toBe(`brain-${grade}`);
      expect(model!.grade).toBe(grade);
      expect([...model!.order, ...model!.fallback].map(step => step.alias)).toEqual([...chains[grade]]);
      const exhausted = modelFor(actor, 'no-subscription');
      const withoutSubscription = grade === 'apex' ? chains.apex.slice(2) : chains[grade].slice(1);
      expect([...exhausted!.order, ...exhausted!.fallback].map(step => step.alias)).toEqual([...withoutSubscription]);
    });
  }
}

test('coordinator seat remains on terra', () => {
  expect(modelFor('TC', 'subscription')?.order.map(step => step.alias)).toEqual(['terra']);
});

test('OP lint accepts apex fallbacks but rejects a non-sol primary', () => {
  const raw = readLlmPackRaw().raw!;
  expect(lintRoles(raw).filter(error => error.includes('roles (OP)'))).toEqual([]);
  const broken = structuredClone(raw);
  const tiers = broken.roles!.tiers as Record<string, { voice_grade: string }>;
  tiers['brain-apex']!.voice_grade = 'brain-high';
  expect(lintRoles(broken).some(error => error.includes('roles (OP).subscription'))).toBe(true);
});
