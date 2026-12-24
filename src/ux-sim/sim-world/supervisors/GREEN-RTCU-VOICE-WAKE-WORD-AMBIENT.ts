import { createVoiceTranscriptHandler } from '../../../voice/addressee.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-RTCU-VOICE-WAKE-WORD-AMBIENT', title: 'Ambient conversation neither wakes nor submits',
  async run(ctx) {
    const calls: string[] = [];
    const handler = createVoiceTranscriptHandler({ submit: text => calls.push(text), notify() {} });
    handler({ kind: 'final', text: 'She said Elanous' });
    const failures: string[] = [];
    const state = handler.state();
    if (state !== 'standby') failures.push('ambient conversation stays in standby');
    if (calls.length !== 0) failures.push('ambient conversation exposes zero tool calls');
    ctx.recorder.event('voice.ambient.check', { state, submitCount: calls.length });
    handler.close();
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
