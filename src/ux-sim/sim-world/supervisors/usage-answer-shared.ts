import { sharedAcpUsage } from '../../../budget/shared-acp-usage.js';
import { readAcpSubscriptionUsage } from '../../../llm/acp-llm/subscription-usage.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'USAGE-ANSWER-SHARED',
  title: 'An unrecognized vendor response is not a successful shared reading',
  async run(ctx) {
    let now = 1_800_000_000_000, reads = 0;
    const ask = () => sharedAcpUsage('agy', async () => {
      reads++;
      return readAcpSubscriptionUsage('agy', { run: async () => 'unknown' });
    }, { stateRoot: ctx.universeRoot, shareMs: 300_000, failMs: 120_000, claimMs: 120_000, now: () => now });
    const errors: string[] = [];
    const attempt = async () => { try { await ask(); return 'success'; } catch (e) { return String(e); } };
    const first = await attempt();
    if (!first.includes('no recognizable usage windows')) errors.push(`first response: ${first}`);
    const second = await attempt();
    if (!second.includes('no recognizable usage windows')) errors.push(`shared failure: ${second}`);
    now += 121_000;
    const third = await attempt();
    if (!third.includes('no recognizable usage windows')) errors.push(`retry response: ${third}`);
    if (reads !== 2) errors.push(`expected 2 vendor reads, got ${reads}`);
    ctx.recorder.event('usage-empty-response', { reads });
    return errors.length ? { ok: false, reason: 'empty response was not rejected', diff: errors.join('; ') } : { ok: true };
  },
}];
