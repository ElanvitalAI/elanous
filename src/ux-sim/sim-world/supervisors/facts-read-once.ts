import { appendFileSync, copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fedKpi } from '../../../fed-state/kpi.js';
import { readWorldPhase } from '../../../world-phase/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FACTS-READ-ONCE', title: 'World phase persists its latest row',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'facts.jsonl');
    const copy = join(ctx.universeRoot, 'copy.jsonl');
    const old = JSON.stringify({ ts: '2020-01-01T00:00:00Z', type: 'phase', kind: 'world.phase', state: 'gate-window' }) + '\n';
    const filler = JSON.stringify({ ts: '2020-01-01T00:00:00Z', type: 'mail', ref: 'x'.repeat(1024) }) + '\n';
    writeFileSync(path, old + filler.repeat(6000));
    copyFileSync(path, copy);
    const first = readWorldPhase({ path }).phase;
    const reference = readWorldPhase({ path: copy }).phase;
    const modulePath = new URL('../../../world-phase/latest-cache.ts', import.meta.url).pathname;
    const child = spawnSync(process.execPath, ['-e', `import { latestWorldPhase } from ${JSON.stringify(modulePath)}; console.log(JSON.stringify(latestWorldPhase(process.argv[1])))`, path], { encoding: 'utf8' });
    let bytes = Infinity;
    try { bytes = JSON.parse(child.stdout).bytesRead; } catch { /* failure stays failure */ }
    appendFileSync(path, JSON.stringify({ ts: '2021-01-01T00:00:00Z', type: 'phase', kind: 'world.phase', state: 'publish' }) + '\n');
    const appended = readWorldPhase({ path }).phase;
    writeFileSync(path, old);
    const replaced = readWorldPhase({ path }).phase;
    const handsPath = join(ctx.universeRoot, 'old-hands.jsonl');
    writeFileSync(handsPath, JSON.stringify({ ts: '2020-01-01T00:00:00Z', type: 'hand', seat: 'HAND-1', state: 'idle', workReady: true }) + '\n');
    const hands = fedKpi({ path: handsPath, now: new Date('2026-03-01T00:00:00Z'), gitLands: false }).idleWithWorkSeats;
    const ok = JSON.stringify(hands) === '["HAND-1"]' && first === 'gate-window' && reference === 'gate-window' && child.status === 0 && bytes < 5_000_000 && appended === 'publish' && replaced === 'gate-window';
    ctx.recorder.event('phase-cache', { first, reference, bytes, appended, replaced, hands });
    return ok ? { ok: true } : { ok: false, diff: `phase cache mismatch: ${first}, ${reference}, bytes=${bytes}, ${appended}, ${replaced}; expected old hand ["HAND-1"], observed ${JSON.stringify(hands)}` };
  },
}];
