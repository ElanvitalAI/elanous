import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './hq-promote-linux-services.js';
import type { SimWorldScenarioContext } from '../types.js';

describe('HQ promote platform scene', () => {
  test('exercises both managers and verifies synthetic handback evidence', async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'hq-promote-scene-'));
    const events: Array<{ name: string; data: Record<string, unknown> }> = [];
    const ctx = { universeRoot, recorder: { step() {}, event(name: string, data: Record<string, unknown>) { events.push({ name, data }); } } } as unknown as SimWorldScenarioContext;
    try {
      const outcome = await simWorldScenarios[0].run(ctx);
      expect(outcome).toEqual({ ok: true });
      expect(events.filter(e => e.name === 'services.preflight').map(e => [e.data.platform, e.data.status])).toEqual([['Linux', 'done'], ['Darwin', 'done']]);
      expect(events.filter(e => e.name === 'services.transfer').map(e => [e.data.platform, e.data.ok])).toEqual([['Linux', true], ['Darwin', true]]);
      expect(events.filter(e => e.name === 'services.transfer-failure').map(e => [e.data.platform, e.data.ok])).toEqual([['Linux', false], ['Darwin', false]]);
      expect(events.filter(e => e.name === 'services.failure').map(e => [e.data.platform, e.data.startup])).toEqual([['Linux', 'startup failed'], ['Darwin', 'startup failed']]);
      expect(events.filter(e => e.name === 'services.missing-preflight').map(e => [e.data.platform, e.data.ok, e.data.status])).toEqual([['Linux', false, 'failed'], ['Darwin', false, 'failed']]);
      expect(events.find(e => e.name === 'handback.synthetic-judge')?.data.verdicts).toEqual([true, false, false, false, false, false, false, false]);
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 30000);
});
