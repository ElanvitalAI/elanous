import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-AGENT-CURSOR-OVERLAY-PROOF.js';

test('browser run overlay frames contain trajectory and step bubbles', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-cursor-overlay-'));
  try {
    const frames: unknown[] = [];
    const ctx = { universeRoot, recorder: { event: (_name: string, frame: unknown) => frames.push(frame) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(frames).toContainEqual({ points: '50,70 210,170', bubble: 'click · Second' });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 20_000);
