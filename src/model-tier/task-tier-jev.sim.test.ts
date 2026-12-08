import { expect, test } from 'bun:test';
import { resolveAutoRoute } from './auto-route.js';

const chats = [
  'Could you help put together an agenda for the team offsite next month?',
  'I am thinking about how to organize next week with my team, any ideas?',
  'What would you suggest for our upcoming project planning session?',
];

test('auto-route sim: three synthetic chats and jev.decide decision evidence', async () => {
  const logs: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const [i, text] of chats.entries()) {
    const route = await resolveAutoRoute({ text, kind: 'chat' }, {
      provider: 'anthropic', useJev: true,
      jevDeps: {
        transport: async () => ({ model: 'synthetic', answers: { tier: { type: 'choice', probabilities: i === 2 ? { loaded: 0.51 } : { loaded: 0.95 } } } }),
        log: (event, data) => logs.push({ event, data }),
      },
    }, { enabled: true });
    expect(route?.source).toBe(i === 2 ? 'fallback' : 'llm');
    expect(route?.tier).toBe(i === 2 ? 'balanced' : 'loaded');
  }
  const decisions = logs.filter(({ event }) => event === 'decision');
  console.log('jev.decide synthetic decision evidence:', JSON.stringify(decisions));
  expect(decisions).toHaveLength(3);
  for (const { data } of decisions) {
    expect(data.usageSite).toBe('model-tier.task-tier');
    expect(typeof data.threshold).toBe('number');
    expect(typeof data.tier).toBe('string');
    expect(typeof data.source).toBe('string');
  }
  expect(decisions[2].data.fallbackReason).toBe('below-threshold');
});
