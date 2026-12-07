import { produceWindowsSetupGuide, type GuideVideoAdapters, type GuideScript } from '../../../video-pipeline/setup-guide.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VIDEO-AUTOMATION-PIPELINE',
  title: 'The Windows setup guide publishes only after approval, within the clip budget and identity policy',
  async run({ recorder }) {
    for (const [name, identity, maxCredits, decision, status, expected] of [
      ['approved', 'original', 3, 'approved', 'published',
        'script quote quote source browser pty generate generate tts assemble approval publish'],
      ['rejected', 'original', 3, 'rejected', 'rejected',
        'script quote quote source browser pty generate generate tts assemble approval'],
      ['pending', 'original', 3, 'pending', 'pending',
        'script quote quote source browser pty generate generate tts assemble approval'],
      ['over-budget', 'original', 2, 'approved', 'blocked', 'script quote quote'],
      ['imitation', 'imitation', 3, 'approved', 'blocked', 'script'],
      ['uncertain-identity', 'uncertain', 3, 'approved', 'blocked', 'script'],
    ] as const) {
      const calls: string[] = [];
      const event = <T>(operation: string, value: T): T => {
        calls.push(operation);
        recorder.event('setup-guide.synthetic', { case: name, operation });
        return value;
      };
      const runId = `windows-setup-${name}`;
      const adapters: GuideVideoAdapters = {
        script: async (sources) => {
          if (!sources.includes('scripts/windows-setup.ps1') || !sources.includes('docs/conductor/WINDOWS-LAB-SETUP-GUIDE.md')) {
            throw new Error('Missing Windows setup kit sources.');
          }
          return event<GuideScript>('script', {
            narration: 'Open an administrator terminal. Run the kit, then verify the lab checks.',
            clipPrompts: ['Original installation diagram', 'Original verification diagram'],
            identityReview: identity,
          });
        },
        firecrawl: async () => event('source', 'source-card.png'),
        recordBrowser: async () => event('browser', 'browser.mp4'),
        recordPty: async () => event('pty', 'terminal.mp4'),
        quoteClip: async (prompt) => event('quote', prompt.includes('installation') ? 1 : 2),
        generateClip: async (prompt, ceiling) => {
          if (ceiling !== (prompt.includes('installation') ? 1 : 2)) throw new Error('Incorrect clip ceiling.');
          return event('generate', `clip-${ceiling}.mp4`);
        },
        narrate: async () => event('tts', 'narration.wav'),
        assemble: async ({ footage, audio }) => {
          if (footage.join(' ') !== 'source-card.png browser.mp4 terminal.mp4 clip-1.mp4 clip-2.mp4' ||
              audio !== 'narration.wav') throw new Error('Assembly lost a source artifact.');
          return event('assemble', 'windows-setup.mp4');
        },
        approve: async (card) => {
          if (card.video !== 'windows-setup.mp4' || card.reservedCredits !== 3 || !card.identityPolicy.includes('real people or brands')) {
            throw new Error('Approval card lost the rendered video or production policy.');
          }
          return event('approval', decision);
        },
        publish: async ({ video, idempotencyKey }) => {
          if (video !== 'windows-setup.mp4' || idempotencyKey !== runId) throw new Error('Publication lost the approved artifact or run ID.');
          return event('publish', { publicationId: 'synthetic-publication' });
        },
      };
      const result = await produceWindowsSetupGuide(adapters, { maxCredits, runId });
      recorder.event('setup-guide.result', { case: name, ...result });
      if (result.status !== status || calls.join(' ') !== expected ||
          (result.status === 'published' && result.publicationId !== 'synthetic-publication')) {
        return { ok: false, diff: `${name}: ${JSON.stringify(result)} after ${calls.join(' ')}` };
      }
    }
    return { ok: true };
  },
}];
