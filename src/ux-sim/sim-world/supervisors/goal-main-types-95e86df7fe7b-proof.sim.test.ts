import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-main-types-95e86df7fe7b-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

test('supervisor runs both real voice proofs', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'voice-proof-'));
  const events: string[] = [];
  const reads: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const scenario = simWorldScenarios[0]!;
  try {
    const result = await scenario.run({ world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot,
      random: () => 0, device: () => { throw new Error('no device'); }, readProduct: (path) => { reads.push(path); return ''; }, recorder });
    expect(result).toEqual({ ok: true });
    expect(reads).toEqual(['apps/pwa/src/components/chat/ChatInput.tsx']);
    expect(events).toEqual(['voice.typecheck', 'chat.no-local-engine', 'chat.no-local-engine', 'chat.microphone-refused', 'voice.fetch-types']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);

test('supervisor retains the original typed fetch proof', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'voice-typed-proof-'));
  const events: Array<{ name: string; data: unknown }> = [];
  const recorder = { event(name: string, data: unknown) { events.push({ name, data }); } } as unknown as SimWorldScenarioContext['recorder'];
  const scenario = simWorldScenarios[1]!;
  try {
    const result = await scenario.run({ world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot,
      random: () => 0, device: () => { throw new Error('no device'); }, readProduct: () => '', recorder });
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([{ name: 'main-types.fetch-contract', data: { compilerExit: 0, ts2352: false,
      sourceFile: 'src/ux-sim/sim-world/desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE.ts' } }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);
