import { brainToPanel } from './chat-capacity-brain-scene.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-HOW-FULL-REST-C1',
  title: 'Chat shows reported context capacity and remaining room',
  async run(ctx) {
    const [unknown, measured, full, missing, actual] = await brainToPanel(ctx.universeRoot);
    const [atOnce, pressed] = [0, 1].map((part) => (text: string | undefined) => text?.split('\n')[part] ?? '');
    const quiet = (text: string | undefined) => !/data-chat-context|tokens|unknown/.test(atOnce!(text)) && pressed!(text) === '';
    const checks = [
      ['an empty chat says nothing', quiet(unknown)],
      ['known: one short word, no numbers', atOnce!(measured).includes('Chat space 42%') && !atOnce!(measured).includes('tokens')],
      ['a press shows used, whole and remaining', pressed!(measured).includes('4,200 / 10,000 tokens used') && pressed!(measured).includes('Remaining: 5,800 tokens')],
      ['full', atOnce!(full).includes('Chat space 100%') && pressed!(full).includes('Remaining: 0 tokens')],
      ['the whole is not known: nothing', quiet(missing)],
      ['brain-reported window', atOnce!(actual).includes('Chat space 0%') && pressed!(actual).includes('Remaining: 1,048,576 tokens')],
      ['reported request usage, behind the press', pressed!(actual).includes('not a context breakdown') && pressed!(actual).includes('21,654') && pressed!(actual).includes('29') && !atOnce!(actual).includes('21,654')],
      ['what the brain did not say is said there', pressed!(actual).includes('Context breakdown: unavailable')],
    ] as const;
    for (const [label, ok] of checks) ctx.recorder.event('chat.context-capacity', { label, ok });
    const failed = checks.filter(([, ok]) => !ok).map(([label]) => label);
    return failed.length ? { ok: false, diff: `context checks failed: ${failed.join(', ')}` } : { ok: true };
  },
}];
