import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runHqToolDoor } from '../../../kit/remote-hand/hq-tool-door.js';
import { simWorldScenarios as burns } from './codex-credit-burn.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-B4381B7D18A0C8CB65E3-PROOF',
  title: 'Credit alert retry and HQ override expiry use the simulated clock',
  async run(ctx) {
    const retry = burns.find(scene => scene.id === 'CODEX-CREDIT-ALERT-RETRY');
    if (!retry) return simWorldFailure('CODEX-CREDIT-ALERT-RETRY missing', 'retry scene missing');
    const result = await retry.run(ctx);
    if (!result.ok) return result;
    const root = join(ctx.universeRoot, 'hq-clock-proof');
    mkdirSync(root, { recursive: true });
    const ledger = join(root, 'events.jsonl');
    writeFileSync(ledger, JSON.stringify({ event: 'llm-override', op: 'set', at: '2001-01-01T00:00:00.000Z', by: 'GUARDIAN', id: 'ovr-clock', scope: 'openai-codex:paid', action: 'skip', why: 'credit burn', until: '2001-01-01T01:00:00.000Z' }) + '\n');
    const previous = process.env.RESOURCE_FACTS_LEDGER;
    process.env.RESOURCE_FACTS_LEDGER = ledger;
    try {
      const call = (time: string) => runHqToolDoor('llm-state', { argsB64: 'e30=' }, { env: { ELANOUS_REMOTE_HOST: 'sim-pad', ELANOUS_TRACK: 'SIM' }, now: () => Date.parse(time) });
      const before = await call('2001-01-01T00:59:59.999Z');
      const at = await call('2001-01-01T01:00:00.000Z');
      const expectedBefore = { answer: { ok: true, result: { state: null, overrides: [{ event: 'llm-override', op: 'set', at: '2001-01-01T00:00:00.000Z', by: 'GUARDIAN', id: 'ovr-clock', scope: 'openai-codex:paid', action: 'skip', why: 'credit burn', until: '2001-01-01T01:00:00.000Z' }] } }, exit: 0 };
      const expectedAt = { answer: { ok: true, result: null }, exit: 0 };
      ctx.recorder.event('hq-override-expiry', { before, at });
      if (JSON.stringify(before) !== JSON.stringify(expectedBefore) || JSON.stringify(at) !== JSON.stringify(expectedAt)) return simWorldFailure(`before=${JSON.stringify(before)} at=${JSON.stringify(at)}`, 'HQ snapshot clock mismatch');
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
      else process.env.RESOURCE_FACTS_LEDGER = previous;
    }
  },
}];
