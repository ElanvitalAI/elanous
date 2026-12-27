import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rtcu-chat-voice-screen.js';

test('RTCU-CHAT-VOICE-SCREEN: consent gate · one card per run · Esc twice stops', async () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['RTCU-CHAT-VOICE-SCREEN']);
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-chat-voice-screen-'));
  try {
    const scenario = simWorldScenarios[0]!;
    for (const seed of [1, 2]) {
      expect(await scenario.run({
        world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot,
        random: () => 0, device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder,
      })).toEqual({ ok: true });
    }
    expect(events.slice(0, 6)).toEqual([
      'rtcu.chat-voice-screen.declined', 'rtcu.chat-voice-screen.typed', 'rtcu.chat-voice-screen.voice',
      'rtcu.chat-voice-screen.no-local-stt', 'rtcu.chat-voice-screen.irreversible', 'rtcu.chat-voice-screen.stopped',
    ]);
    expect(events).toHaveLength(12);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
