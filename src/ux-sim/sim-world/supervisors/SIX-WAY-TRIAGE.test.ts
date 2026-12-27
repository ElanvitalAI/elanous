import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios as fleetScenarios } from '../fleet/six-way-triage.js';
import { sixWayScene } from './SIX-WAY-TRIAGE.js';

describe('the supervisors triage proof', () => {
  test('fails closed if a required walk is removed or fails', async () => {
    const root = mkdtempSync(join(tmpdir(), 'six-way-pin-'));
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as Parameters<ReturnType<typeof sixWayScene>['run']>[0];
    try {
      const missing = await sixWayScene(fleetScenarios.filter(s => s.id !== 'SIX-WAYS-AGAIN')).run(ctx);
      expect(missing.ok).toBe(false);
      const broken = fleetScenarios.map(s => s.id === 'SIX-WAYS-AGAIN' ? { ...s, run: async () => ({ ok: false as const, reason: 'removed behavior', diff: 'removed behavior' }) } : s);
      const failed = await sixWayScene(broken).run(ctx);
      expect(failed.ok).toBe(false);
      if (!failed.ok) expect(failed.diff).toContain('removed behavior');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
