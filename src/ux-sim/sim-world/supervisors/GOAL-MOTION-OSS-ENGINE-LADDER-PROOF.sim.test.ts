import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { validateConfig } from '../../../video-pipeline/config.js';
import { simWorldScenarios } from './GOAL-MOTION-OSS-ENGINE-LADDER-PROOF.js';

test('synthetic shot requests exercise the live planner and license refusal', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'motion-oss-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.filter(name => name === 'engine.selected')).toHaveLength(3);
    expect(events.filter(name => name === 'engine.refused')).toHaveLength(4);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);

test('config cannot introduce denied engines as patches or new capabilities', () => {
  for (const id of ['remotion', 'Fish Speech', 'AudioCraft-weights']) {
    const impl = { id, tier: 'free', probe: { kind: 'cmd', value: 'synthetic' } };
    expect(validateConfig({ impls: { [id]: { ...impl, capability: 'tts' } } })).not.toEqual([]);
    expect(validateConfig({ capabilities: { custom: { what: 'Synthetic', impls: [impl] } } })).not.toEqual([]);
  }
});
