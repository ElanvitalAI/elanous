import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const keys = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_CONFIG_DIR', 'ELANOUS_SESSION_ROOT',
  'ELANOUS_TEST_FAKE_LLM', 'ELANOUS_TEST_FAKE_LLM_RESPONSE', 'ELANOUS_TEST_FAKE_LLM_TOOL_CALL'] as const;
let root: string;
let original: Record<string, string | undefined>;
let launchStoryChatHandoff: typeof import('./launch-story-chat-handoff.js').launchStoryChatHandoff;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'launch-story-chat-'));
  original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  process.env.ELANOUS_CONFIG_DIR = root;
  process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
  ({ launchStoryChatHandoff } = await import('./launch-story-chat-handoff.js'));
}, 120_000);

afterAll(() => {
  if (original) for (const key of keys) {
    const value = original[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  if (root) rmSync(root, { recursive: true, force: true });
});

test('chat turns hand the generated page to the booking part without a path', async () => {
  const result = await launchStoryChatHandoff(root, 'Make a booking page for my booth');
  expect(result.parts).toEqual([{ kind: 'booking', title: 'Book a visit' }]);
  expect(result.page).toContain('<h1>Oak Salon</h1>');
  expect(result.visible).toContain(result.workId);
  expect(result.workId).not.toBe('');
  expect(result.repeatedWorkId).toBe(result.workId);
  expect(result.workCount).toBe(1);
  expect(result.page + result.visible).not.toMatch(/[\uac00-\ud7a3\u1100-\u11ff\u3130-\u318f]/u);
}, 120_000);
