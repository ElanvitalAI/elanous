import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-LAND-QUEUE-LEGACY-DEAD-END',
  title: 'The retired OP queue cannot report a successful enqueue',
  async run(ctx) {
    const queue = join(ctx.universeRoot, 'land-queue.tsv');
    const original = '48052\told-head\tbranch\tevidence\n';
    writeFileSync(queue, original);
    const result = spawnSync('zsh', [resolve('land-enqueue.sh'), '48051', ctx.universeRoot], {
      env: { ...process.env, LAND_Q: queue }, encoding: 'utf8', timeout: 5000,
    });
    if (result.status !== 1 || !result.stderr.includes('REFUSE legacy-queue-retired:') ||
        !result.stderr.includes('pregate-light') || readFileSync(queue, 'utf8') !== original) {
      return { ok: false, reason: 'legacy enqueue must refuse without changing the queue', diff: JSON.stringify({ status: result.status, stderr: result.stderr }) };
    }
    ctx.recorder.event('legacy-queue-retired', { refused: true, queueUnchanged: true });
    return { ok: true };
  },
}];
