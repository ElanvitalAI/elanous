// Partial C1: a failed COS unanswered-request read must not masquerade as an empty queue.
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { emptyAgentState } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { createMailQueueBody, liveMailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COS-RX-OVERDUE-ESCALATE-REST-C1',
  title: 'COS reports an unreadable unanswered-request ledger',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, `unanswered-${ctx.seed}`);
    const card = loadCard('steward-mail');
    const env = { stateRoot, card };
    const live = liveMailQueueDeps(env, { storePath: join(stateRoot, 'missing.db') });
    const body = createMailQueueBody(env, { ...live, queue: () => [], depth: () => 0, stewardTick: async () => 'sim' });
    const context = { now: new Date('2026-12-11T12:00:00.000Z'), card, state: emptyAgentState(), recall: null, level: 'live' as const };
    const obs = await withPolicies(card.policies, async () => body.observe(context));
    if (!obs.unreadable?.includes('Unanswered requests could not be read')) {
      return simWorldFailure('unanswered read failure hidden', `expected unreadable unanswered requests; got ${String(obs.unreadable)}`);
    }
    ctx.recorder.event('cos.unanswered.read-failure', { unreadable: obs.unreadable });
    return { ok: true };
  },
}];
