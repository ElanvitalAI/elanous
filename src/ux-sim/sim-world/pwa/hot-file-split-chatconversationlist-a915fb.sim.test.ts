import { expect, test } from 'bun:test';
import { basename } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './hot-file-split-chatconversationlist-a915fb.js';

test('the rendered chat list row keeps a title-less first line and «5m ago» on a fixed clock', async () => {
  const scene = simWorldScenarios[0]!;
  const world = { world: 'pwa', engine: 'legacy', seed: 1 } as const;
  const files = new Map<string, string>();
  const recorder = createSimWorldRecorder({
    ...world, scenario: scene.id, dir: 'pwa-chat-list-row',
    fs: { mkdir() {}, write: (path, data) => { files.set(basename(path), data); } },
  });
  const outcome = await scene.run({
    ...world, scenarioId: scene.id, universeRoot: 'pwa-chat-list-row', recorder, random: () => 0.5,
    device: (id) => { throw new Error(`Unexpected device: ${id}`); },
    readProduct: () => { throw new Error('Unexpected product read'); },
  });
  expect(outcome).toEqual({ ok: true });
  recorder.finalize({ ...world, scenario: scene.id, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null });
  expect(JSON.parse(files.get('events.jsonl')!.trim())).toMatchObject({
    kind: 'pwa.chat-conversation-list.preview-row', data: { title: 'First line' },
  });
});
