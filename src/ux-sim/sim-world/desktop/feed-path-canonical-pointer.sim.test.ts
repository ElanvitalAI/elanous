import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { productReader } from '../product-files.js';
import { simWorldScenarios } from './feed-path-canonical-pointer.js';

test('records one canonical pointer path from each checked-in desktop update document', async () => {
  const id = 'FEED-PATH-CANONICAL-POINTER';
  const scene = simWorldScenarios.find((scenario) => scenario.id === id);
  expect(scene).toBeDefined();

  const events: unknown[] = [];
  const recorder = {
    event(name: string, data: Readonly<Record<string, unknown>>) { events.push({ name, data }); },
  } as SimWorldScenarioContext['recorder'];

  expect(await scene!.run({
    world: 'desktop', scenarioId: id, engine: 'legacy', seed: 1,
    universeRoot: '', random: () => 0, device: () => { throw new Error('Unexpected device access'); },
    recorder,
    readProduct: productReader(process.cwd(), recorder, new Set()),
  })).toEqual({ ok: true });
  expect(events).toEqual([
    {
      name: 'desktop.feed_pointer.document',
      data: {
        synthetic: true,
        document: 'docs/conductor/DESKTOP-UPDATE-ARCHITECTURE.md',
        paths: ['/feed/pointer.json'],
      },
    },
    {
      name: 'desktop.feed_pointer.document',
      data: {
        synthetic: true,
        document: 'docs/manual/MANUAL-desktop-sign-publish-update.md',
        paths: ['/feed/pointer.json'],
      },
    },
  ]);
});
