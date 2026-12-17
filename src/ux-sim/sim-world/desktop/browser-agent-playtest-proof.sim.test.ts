import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './browser-agent-playtest-proof.js';

test('registered scene: agent-drive playtest on the real pane files two cards, re-checks them fixed and keeps bounds and scope closed', async () => {
  const root = join(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/browser-agent-playtest-proof.yaml'), 'utf8')).toContain('id: GOAL-BROWSER-AGENT-PLAYTEST-PROOF');
  const home = mkdtempSync(join(tmpdir(), 'browser-agent-playtest-'));
  const checks: Array<{ name: string; pass: boolean }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: home, recorder: { event: (_: string, data: { name: string; pass: boolean }) => checks.push(data) } } as never);
    expect(checks.filter((c) => !c.pass)).toEqual([]);
    expect(checks.length).toBe(19);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 30_000);
