import { join } from 'node:path';
import { renameSync, writeFileSync } from 'node:fs';
import { readWorldPhase } from '../../../world-phase/index.js';
import { latestWorldPhase } from '../../../world-phase/latest-cache.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FACTS-READ-ONCE-REPLACED', title: 'Replacing the ledger rebuilds world phase cache',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'replace-ledger.jsonl');
    const replacement = join(ctx.universeRoot, 'replacement.jsonl');
    const old = JSON.stringify({ ts: '2026-01-01T00:00:00Z', type: 'phase', kind: 'world.phase', state: 'publish' }) + '\n';
    const next = JSON.stringify({ ts: '2026-01-02T00:00:00Z', type: 'phase', kind: 'world.phase', state: 'dev-normal' }) + '\n';
    writeFileSync(path, old.repeat(100));
    const first = readWorldPhase({ path }).phase;
    writeFileSync(replacement, next);
    renameSync(replacement, path);
    const after = latestWorldPhase(path);
    const phase = readWorldPhase({ path }).phase;
    ctx.recorder.event('replaced-ledger', { first, phase, bytes: after.bytesRead });
    return first === 'publish' && phase === 'dev-normal' && after.bytesRead === Buffer.byteLength(next)
      ? { ok: true } : { ok: false, diff: `replacement: first=${first} phase=${phase} bytes=${after.bytesRead}` };
  },
}];
