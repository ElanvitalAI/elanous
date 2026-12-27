import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './rtcu-chat-voice-screen-repair.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2, 3, 4, 5]) test(`repair scene in desktop universe seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'screen-stop-repair-'));
  try {
    const events: { name: string; data: { phase?: string; actions?: string[] } }[] = [];
    const recorder = { event(name: string, data: { phase?: string; actions?: string[] }) { events.push({ name, data }); } } as unknown as SimWorldScenarioContext['recorder'];
    const scenario = simWorldScenarios[0]!;
    expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot,
      random: () => 0, device: () => { throw new Error('no device'); },
      readProduct: () => { throw new Error('Unexpected product read'); }, recorder })).toEqual({ ok: true });
    const cancelled = events.filter(event => event.name === 'chat.screen.cancelled');
    expect(cancelled.map(event => event.data.phase)).toEqual(['prepare', 'start approval', 'consent', 'confirmation']);
    expect(cancelled.slice(0, 2).map(event => event.data.actions?.filter(action => action === 'stop').length)).toEqual([1, 1]);
    expect(cancelled.every(event => !event.data.actions?.includes('run'))).toBe(true);
    expect(events.some(event => event.name === 'chat.composer.voice')).toBe(true);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
