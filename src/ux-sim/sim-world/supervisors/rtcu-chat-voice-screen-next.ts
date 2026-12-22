// Synthetic dictation at the ChatInput callback entry, with the real gate and fake-brain run.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, windows, inherited-fd):
// n/a: this change starts no process and owns no descriptors.
import { join } from 'node:path';
import { submitDictatedScreenTask } from '../../../../apps/pwa/src/lib/chat-screen-gate.js';
import { harness } from '../desktop/rtcu-chat-voice-screen.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-CHAT-VOICE-SCREEN-NEXT-PROOF',
  title: 'One completed voice command produces one screen result card without Send',
  async run(ctx) {
    const root = (name: string) => join(ctx.universeRoot, `voice-next-${ctx.seed}`, name);
    const voice = harness(root('accepted'), ctx.seed);
    const transcript = ':screen Notes: new note with today meeting memo';
    const handled = await submitDictatedScreenTask(voice.gate, transcript, '');
    const cards = voice.events.flatMap(event => event.type === 'card' ? [event.card] : []);
    ctx.recorder.event('rtcu.voice-next.card', { handled, runs: voice.runs(), cards: cards.length });
    if (!handled || voice.runs() !== 1 || cards.length !== 1 || cards[0]?.status !== 'done'
      || cards[0]?.app !== 'Notes' || cards[0]?.title !== 'new note with today meeting memo'
      || voice.events.map(event => event.type).join(',') !== 'disclosure,thinking,card'
      || voice.executed.join(',') !== 'click 12 34') {
      return simWorldFailure('one voice must produce one consented run and one done card', JSON.stringify(voice.events));
    }
    // Existing text must not be silently replaced or sent. Ordinary speech stays ordinary chat.
    for (const [text, draft] of [[transcript, 'unfinished draft'], ['Notes: new note', ''], ['', '']]) {
      if (await submitDictatedScreenTask(voice.gate, text!, draft!)) {
        return simWorldFailure('non-command or existing draft was consumed', text!);
      }
    }
    if (voice.runs() !== 1 || await submitDictatedScreenTask(undefined, transcript, '')) {
      return simWorldFailure('dictation fallback started another run', 'expected one run');
    }
    const declined = harness(root('declined'), ctx.seed, { allow: false });
    if (await submitDictatedScreenTask(declined.gate, transcript, '') || declined.runs() !== 0
      || declined.events.some(event => event.type === 'card')) {
      return simWorldFailure('declining consent must preserve dictation without running', 'expected zero cards');
    }
    ctx.recorder.event('rtcu.voice-next.fallback', { runs: declined.runs() });
    return { ok: true };
  },
}];
