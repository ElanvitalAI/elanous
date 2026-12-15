import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as doctor } from '../ops/bottleneck-doctor-masked-by-ready.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46569-PROOF',
  title: 'Bottleneck doctor failure paths and same-head landing evidence',
  async run(ctx) {
    const replay = await doctor[0]!.run(ctx);
    if (!replay.ok) return replay;

    const pr: PrInfo = {
      number: 46569, head: 'b'.repeat(40), base: 'main', draft: false, state: 'OPEN',
      title: 'Verify bottleneck doctor failure paths', author: 'fixture',
      files: ['src/ux-sim/sim-world/ops/bottleneck-doctor-masked-by-ready.ts'],
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: pr.head, host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/goal-land-repair-46569-proof.test.ts'], focusedExit: 0,
    };
    const attempts: string[] = [];
    const tick = async (name: string, receipt: Receipt | null, fail = 0) => {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const result = await tickLand({
        stateRoot, now: () => new Date('2026-12-15T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => receipt, olderReceiptHead: () => null,
        focused: () => ({ pass: 1, fail }), security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: '' }; },
        post: () => {}, record: () => {},
      });
      return result.decisions.find(d => d.pr === pr.number && d.head === pr.head);
    };
    const missing = await tick('missing', null);
    const mismatch = await tick('mismatch', { ...green, head: 'a'.repeat(40) });
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const failing = await tick('failing', green, 1);
    const repaired = await tick('repaired', green);
    const outcomes = { missing, mismatch, conflict, failing, repaired, attempts };
    ctx.recorder.event('land.repair.admission', outcomes);
    return missing?.action === 'wait' && missing.cls === 'no-receipt'
      && mismatch?.action === 'wait' && mismatch.cls === 'no-receipt'
      && conflict?.cls === 'merge-conflict' && failing?.cls === 'baseline-failing-focused'
      && repaired?.action === 'land' && attempts.length === 1 && attempts[0] === 'repaired'
      ? { ok: true }
      : { ok: false, reason: 'Unexpected receipt admission', diff: JSON.stringify(outcomes) };
  },
}];
