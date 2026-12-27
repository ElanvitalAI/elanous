import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE.js';
import type { SimWorldScenarioContext } from '../types.js';

test('desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'no-local-engine-'));
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  try {
    const scenario = simWorldScenarios[0]!;
    expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot,
      random: () => 0, device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('unexpected product read'); }, recorder })).toEqual({ ok: true });
    expect(events).toEqual(['chat.no-local-engine', 'chat.no-local-engine', 'chat.microphone-refused']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('desktop voice scene can run twice without leaking globals', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'no-local-engine-repeat-'));
  const originalFetch = globalThis.fetch;
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const scenario = simWorldScenarios[0]!;
  const context: SimWorldScenarioContext = { world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot,
    random: () => 0, device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('unexpected product read'); }, recorder };
  try {
    expect(await scenario.run(context)).toEqual({ ok: true });
    expect(await scenario.run(context)).toEqual({ ok: true });
    expect(events).toEqual(['chat.no-local-engine', 'chat.no-local-engine', 'chat.microphone-refused',
      'chat.no-local-engine', 'chat.no-local-engine', 'chat.microphone-refused']);
    expect(globalThis.fetch).toBe(originalFetch);
    expect(Object.getOwnPropertyDescriptor(globalThis, 'navigator')).toEqual(originalNavigator);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
