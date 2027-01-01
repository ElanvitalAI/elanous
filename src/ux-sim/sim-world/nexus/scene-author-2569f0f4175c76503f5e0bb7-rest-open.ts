// SCENE-AUTHOR-2569F0F4175C76503F5E0BB7-REST-OPEN: preserve the existing sender proof and require the named entry.
import { existsSync } from 'node:fs';
import { simWorldScenarios as senderScenes } from './strip-push-privacy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-2569F0F4175C76503F5E0BB7-REST-OPEN',
  title: 'The remaining Live Activity proof runs at its shipped entry point',
  async run(ctx) {
    const sender = await senderScenes[0]!.run(ctx);
    ctx.recorder.event('existing-sender-proof', { ok: sender.ok });
    const entry = new URL('./ELAN-ASK-RUN-601E5518-7273-4588-89A8-DD58D040AB91-1-REST-OPEN.ts', import.meta.url);
    if (!existsSync(entry)) return simWorldFailure('required lifecycle entry is missing', 'required lifecycle entry is missing');
    if (!sender.ok) return sender;
    const module = await import(entry.href) as { simWorldScenarios: readonly SimWorldScenario[] };
    if (!Array.isArray(module.simWorldScenarios) || module.simWorldScenarios.length === 0) return simWorldFailure('required lifecycle entry has no scenarios');
    for (const scenario of module.simWorldScenarios) {
      const result = await scenario.run(ctx);
      if (!result.ok) return result;
    }
    return simWorldFailure('synthetic-event and restart recovery assertions are not implemented');
  },
}];
