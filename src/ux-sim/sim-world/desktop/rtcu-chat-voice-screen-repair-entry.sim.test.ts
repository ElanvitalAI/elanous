import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './rtcu-chat-voice-screen-repair.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2, 3, 4, 5]) test(`repair scene in desktop universe seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'screen-stop-repair-'));
  try {
    const events: string[] = [];
    const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
    const scenario = simWorldScenarios[0]!;
    expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot,
      random: () => 0, device: () => { throw new Error('no device'); }, recorder })).toEqual({ ok: true });
    expect(events.filter(event => event === 'chat.screen.cancelled')).toHaveLength(4);
    expect(events).toContain('chat.composer.voice');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
