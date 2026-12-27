import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rtcu-chat-voice-screen-next.js';

test('one voice → one card through the live dictation entry', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'voice-next-'));
  const events: string[] = [];
  try {
    const scenario = simWorldScenarios[0]!;
    for (const seed of [1, 2]) {
      expect(await scenario.run({
        world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot,
        random: () => 0, device: () => { throw new Error('no device'); },
        readProduct: () => { throw new Error('Unexpected product read'); },
        recorder: { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'],
      })).toEqual({ ok: true });
    }
    expect(events).toEqual(['rtcu.voice-next.card', 'rtcu.voice-next.fallback', 'rtcu.voice-next.card', 'rtcu.voice-next.fallback']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
