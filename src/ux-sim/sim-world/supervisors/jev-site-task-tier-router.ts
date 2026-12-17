import { resolveAutoRoute } from '../../../model-tier/auto-route.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JEV-SITE-TASK-TIER-ROUTER',
  title: 'Auto route: three member chats and Jev fallback',
  async run(ctx) {
    const chats = [
      'Could you help put together an agenda for the team offsite next month?',
      'I am thinking about how to organize next week with my team, any ideas?',
      'What would you suggest for our upcoming project planning session?',
    ];
    const logs: Record<string, unknown>[] = [];
    for (const [i, text] of chats.entries()) {
      const route = await resolveAutoRoute({ text, kind: 'chat' }, {
        provider: 'anthropic', jevDeps: {
          transport: async () => ({ model: 'synthetic', answers: { tier: { type: 'choice', probabilities: { loaded: i === 2 ? 0.51 : 0.95 } } } }),
          log: (event, data) => { if (event === 'decision') logs.push(data); },
        },
      }, { enabled: true });
      if (route?.tier !== (i === 2 ? 'balanced' : 'loaded') || route.source !== (i === 2 ? 'fallback' : 'llm'))
        return { ok: false, reason: 'route mismatch', diff: JSON.stringify(route) };
    }
    if (logs.length !== 3 || logs[2].fallbackReason !== 'below-threshold')
      return { ok: false, reason: 'missing decision evidence', diff: JSON.stringify(logs) };
    ctx.recorder.event('jev.decide', { decisions: logs });
    return { ok: true };
  },
}];
