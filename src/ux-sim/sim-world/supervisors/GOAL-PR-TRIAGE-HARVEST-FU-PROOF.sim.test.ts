import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replayDrafts, seedDrafts } from './GOAL-PR-TRIAGE-HARVEST-FU-PROOF.js';

test('held drafts and conflict refreshes survive a fresh triage process', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harvest-fu-'));
  try {
    seedDrafts(root);
    const first = await replayDrafts(root);
    expect(first.classes).toEqual(['keep', 'keep', 'candidate', 'incident', 'incident', 'ready']);
    expect(first.reasons).toEqual([true, true]);
    expect(first.calls).toEqual(['ready 6', 'refresh 4', 'refresh 5']);
    expect(first.refreshed).toEqual([4, 5]);
    expect(first.jobs).toEqual([]);
    const module = new URL('./GOAL-PR-TRIAGE-HARVEST-FU-PROOF.ts', import.meta.url);
    const child = Bun.spawnSync([process.execPath, '-e',
      `import { replayDrafts } from ${JSON.stringify(module.href)}; console.log(JSON.stringify(await replayDrafts(process.argv[1])))`, root]);
    expect(child.stderr.toString()).toBe('');
    expect(child.exitCode).toBe(0);
    expect(JSON.parse(child.stdout.toString())).toEqual(first);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
