// PR #53241: exercise consumers against a synthetic HQ, not the operator's house.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-53241-PROOF',
  title: 'Operating house consumers identify the real folder and preserve isolated roots',
  async run(ctx) {
    const home = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'operating-root-'));
    try {
      // homedir can be cached: select the synthetic home before a fresh process starts.
      const child = spawnSync(process.execPath, [join(import.meta.dir, 'REBUILD-PR-53241-scene.ts')], {
        env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 30_000,
      });
      if (child.status !== 0) return { ok: false, reason: 'scene failed', diff: child.stderr || String(child.error) };
      const { observed, expected } = JSON.parse(child.stdout);
      ctx.recorder.event('operating-root.by-path', { observed, expected });
      return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'operating root mismatch', diff: JSON.stringify({ observed, expected }) };
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
}];
