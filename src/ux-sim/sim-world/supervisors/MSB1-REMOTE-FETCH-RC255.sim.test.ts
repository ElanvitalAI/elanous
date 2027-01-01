import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { prove, simWorldScenarios } from './MSB1-REMOTE-FETCH-RC255.js';

for (const scenario of simWorldScenarios) {
  test(scenario.title, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'msb1-rc255-scene-'));
    try {
      const context = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(context)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}

test('the disabling mutation (rc passthrough) makes the proof RED', () => {
  const root = mkdtempSync(join(tmpdir(), 'msb1-rc255-mutation-'));
  try {
    const out = prove(root, true);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.reason).toBe('repair-off');
    expect(out.diff).toContain('want rc=null reason=remote-mem-wait');
    expect(out.diff).toContain('memory refusal: receipt rc=255 reason=none, job rc=255 why=none; want rc=null reason=remote-mem-wait why=infra remote-mem-wait');
    expect(out.diff).toContain('23GB with commit-graph warning: memory refusal: receipt rc=255 reason=none, job rc=255 why=none');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
