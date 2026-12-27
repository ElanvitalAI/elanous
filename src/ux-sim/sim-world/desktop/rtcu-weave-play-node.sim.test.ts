import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rtcu-weave-play-node.js';

test('RTCU-WEAVE-PLAY-NODE replays both actions and refuses live or tampered input', async () => {
  const root = mkdtempSync(join(tmpdir(), 'weave-play-scene-'));
  const events = new Map<string, unknown>();
  const recorder = { event(name: string, data: unknown) { events.set(name, data); } } as SimWorldScenarioContext['recorder'];
  try {
    const result = await simWorldScenarios[0]!.run({
      world: 'desktop', scenarioId: 'RTCU-WEAVE-PLAY-NODE', engine: 'legacy', seed: 1,
      universeRoot: root, random: () => 0, device: () => { throw new Error('Unexpected device'); },
      readProduct: () => { throw new Error('Unexpected product read'); }, recorder,
    });
    expect(result).toEqual({ ok: true });
    expect(events.get('weave.play.result-widget')).toMatchObject({
      outputs: ['open-settings:terminal', 'open-settings:design', 'note-save:terminal', 'note-save:design'],
      ledgerModes: ['dry-run', 'dry-run'], acts: 0, live: 0, costUsd: 0,
    });
    expect(events.get('weave.play.edges')).toMatchObject({
      pending: ['needs-human', 'pending'], partial: ['note-save'], liveRefused: true, tampered: ['failed', 'refused'],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
