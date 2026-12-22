import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-RTCU-ELEMENT-ANCHOR-STABLE-PROOF.js';

test('three UI variations anchor successfully through recipe replay; uncertain targets stop', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rtcu-anchor-'));
  const checks: Array<{ name: string; pass: boolean }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, seed: 1, random: () => 0,
      recorder: { event: (_: string, data: { name: string; pass: boolean }) => checks.push(data) } } as never);
    expect(checks.filter(c => !c.pass)).toEqual([]);
    expect(checks.filter(c => c.name.startsWith('variation '))).toHaveLength(3);
    expect(checks.filter(c => c.name.startsWith('stop '))).toHaveLength(5);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
