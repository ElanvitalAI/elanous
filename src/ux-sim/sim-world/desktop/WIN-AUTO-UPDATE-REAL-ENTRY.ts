import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { nativeFallbackPolicy } from '../../../../apps/desktop/src/first-run-win-native.js';
import { childEnv } from './win-auto-update-chain.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-AUTO-UPDATE-REAL-ENTRY',
  title: 'Windows desktop startup updates the bundled CLI and reports Update before Python',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'win-entry-'));
    try {
      const child = spawnSync(process.execPath, [join(import.meta.dir, 'WIN-AUTO-UPDATE-REAL-ENTRY.fixture.ts'), root], {
        env: { ...childEnv(root), LOCALAPPDATA: root, APPDATA: root, LANG: 'en_US.UTF-8' },
        encoding: 'utf8', timeout: nativeFallbackPolicy().installTimeoutMs,
      });
      if (child.status !== 0) throw new Error([child.error, child.stdout, child.stderr].join('\n'));
      ctx.recorder.event('win.main.applied', JSON.parse(child.stdout.trim().split('\n').at(-1)!));
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
