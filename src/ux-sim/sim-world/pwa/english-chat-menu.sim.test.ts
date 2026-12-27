import { expect, test } from 'bun:test';
import { basename } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './english-chat-menu.js';

test('PWA chat menu meets the English accessible names done-when', async () => {
  const scene = simWorldScenarios[0]!;
  const world = { world: 'pwa', engine: 'legacy', seed: 1 } as const;
  const files = new Map<string, string>();
  const recorder = createSimWorldRecorder({
    ...world, scenario: scene.id, dir: 'pwa-chat-menu',
    fs: { mkdir() {}, write: (path, data) => { files.set(basename(path), data); } },
  });
  const outcome = await scene.run({
    ...world, scenarioId: scene.id, universeRoot: 'pwa-chat-menu', recorder, random: () => 0.5,
    device: (id) => { throw new Error(`Unexpected device: ${id}`); },
    readProduct: () => { throw new Error('Unexpected product read'); },
  });
  expect(outcome).toEqual({ ok: true });
  expect(recorder.finalize({ ...world, scenario: scene.id, expected: 'green', actual: 'pass', verdict: 'pass',
    diffFirstLine: null, observedReason: null }).ok).toBe(true);
  expect(JSON.parse(files.get('events.jsonl')!.trim())).toMatchObject({
    kind: 'pwa.chat-menu.done-when',
    data: { list: true, search: true, trigger: true, copy: true, name: true, closed: true },
  });
});
