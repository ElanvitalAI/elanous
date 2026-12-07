import { expect, test } from 'bun:test';
import { produceWindowsSetupGuide, type GuideVideoAdapters } from './setup-guide.js';

test('a rejected Windows setup video is never sent to the publishing API', async () => {
  const clipPrompts: string[] = [];
  const adapters: GuideVideoAdapters = {
    script: async () => ({ narration: 'Use the setup kit.', clipPrompts, identityReview: 'original' }),
    firecrawl: async () => 'source',
    recordBrowser: async () => 'browser',
    recordPty: async () => 'terminal',
    quoteClip: async () => 1,
    generateClip: async () => 'clip',
    narrate: async () => 'audio',
    assemble: async () => 'setup.mp4',
    approve: async () => 'rejected',
    publish: async () => { throw new Error('unexpected publication'); },
  };
  const result = await produceWindowsSetupGuide(adapters, { maxCredits: clipPrompts.length, runId: 'test' });
  expect(result).toEqual({ status: 'rejected', video: 'setup.mp4' });
});
