// Preserve the original type regression proof and exercise the repaired rail reader with real input.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askedNow } from '../../../loops/rail-landing.js';
import { simWorldScenarios as original } from './goal-main-types-ab6a14aa559e-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-AB6A14AA559E-REST-REMAINING',
  title: 'Recovery type repairs remain intact',
  async run(ctx) {
    const proof = original[0];
    if (!proof) return simWorldFailure('original recovery proof missing');
    const prior = await proof.run(ctx);
    if (!prior.ok) return prior;

    const loops = join(ctx.universeRoot, 'loops');
    mkdirSync(loops, { recursive: true });
    const events = [
      { id: 'first', at: '2026-12-23T00:00:00.000Z', topic: 'rail.now', actor: 'OP' },
      { id: 'latest', at: '2026-12-23T00:01:00.000Z', topic: 'rail.now', actor: 'OP' },
      { id: 'other-host', at: '2026-12-23T00:02:00.000Z', topic: 'rail.now', actor: 'OP', hosts: ['guest'] },
    ];
    writeFileSync(join(loops, 'trigger-events.jsonl'), events.map(e => JSON.stringify(e)).join('\n') + '\n');
    const now = Date.parse('2026-12-23T00:03:00.000Z');
    const result = askedNow(ctx.universeRoot, '', now);
    if (result?.id !== 'latest' || result.actor !== 'OP' || result.at !== 1797984060000) {
      return simWorldFailure('rail did not select the latest local request', JSON.stringify(result));
    }
    const repeated = askedNow(ctx.universeRoot, '', now);
    if (repeated?.id !== 'latest' || repeated.actor !== 'OP' || repeated.at !== 1797984060000) {
      return simWorldFailure('repeated rail read changed the request', JSON.stringify(repeated));
    }
    if (askedNow(ctx.universeRoot, '', Date.parse('2026-12-23T01:01:00.000Z')) !== null) {
      return simWorldFailure('expired request accepted');
    }
    writeFileSync(join(loops, 'trigger-events.jsonl'), JSON.stringify({ id: 'unknown', at: 'unknown', topic: 'rail.now', actor: 'OP' }) + '\n');
    if (askedNow(ctx.universeRoot, '', now) !== null) return simWorldFailure('request with unknown time accepted');
    ctx.recorder.event('recovery-remaining', { selected: result.id, expired: true });
    return { ok: true };
  },
}];
