import { recordDrawerAgentAction } from '../../../../apps/desktop/src/browser-world-drawer-agent-receipts.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './office-helpdesk-driver-reinstall.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'printer-scene-'));
  const events: string[] = [];
  try {
    const recorder = { event(name: string) { events.push(name); } } as SimWorldScenarioContext['recorder'];
    expect(await scene.run({ world: 'desktop', scenarioId: scene.id, engine: 'legacy', seed: 1,
      universeRoot: root, random: () => 0, device: () => { throw new Error('no device'); }, recorder })).toEqual({ ok: true });
    expect(events).not.toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Receipts must preserve the repair evidence and never label needs-human as done.
test('printer card persists in the desktop action receipt without the package handle', async () => {
  const rows: Record<string, unknown>[] = [];
  const bridge = { recordAction(row: Record<string, unknown>) { rows.push(row); } } as unknown as Parameters<typeof recordDrawerAgentAction>[0];
  recordDrawerAgentAction(bridge, () => {}, 'recipe', { packageHandle: 'printer:private' }, { ok: true, result: {
    step: 'printer-driver-reinstall', outcome: 'needs-human', checks: [], rollback: 'verified', card: { reason: 'spooler-restart-failed' },
  } }, 0);
  expect(rows[0]?.ok).toBe(false);
  expect(JSON.parse(String(rows[0]?.result))).toMatchObject({ outcome: 'needs-human', rollback: 'verified', card: { reason: 'spooler-restart-failed' } });
  expect(JSON.stringify(rows)).not.toContain('printer:private');
});
