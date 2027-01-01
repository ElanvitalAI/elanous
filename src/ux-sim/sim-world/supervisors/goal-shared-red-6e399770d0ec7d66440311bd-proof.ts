import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-6E399770D0EC7D66440311BD-PROOF',
  title: 'Installed source policy path ratchet remains green',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const result = spawnSync('bun', ['test', 'scripts/ratchets/module-relative-policy.test.ts'], {
      cwd: root, encoding: 'utf8', timeout: 90000,
    });
    ctx.recorder.event('policy-ratchet', { status: result.status, signal: result.signal });
    if (result.status !== 0) return simWorldFailure('Installed source policy ratchet failed', `${result.error ?? ''} ${result.stderr}`);
    return { ok: true };
  },
}];
