import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { runRecoveryScene } from './FU-MAIN-D7F46AA0B7F090A5CAF5-REST-REMAINING.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63814-PROOF',
  title: 'Recovery scene uses the running Bun, not a PATH offload shim',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'bun-shim-'));
    try {
      const windows = process.platform === 'win32';
      const shim = join(root, windows ? 'bun.cmd' : 'bun');
      writeFileSync(shim, windows ? '@echo off\r\nexit /b 75\r\n' : '#!/bin/sh\nexit 75\n');
      if (!windows) chmodSync(shim, 0o755);
      return await runRecoveryScene(ctx, { ...process.env, NODE_ENV: 'production', FLEET_BATCH_WORK: 'synthetic', PATH: root + delimiter + (process.env.PATH ?? '') });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
