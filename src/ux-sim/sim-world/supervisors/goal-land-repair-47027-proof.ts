import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as judge } from '../judge/review-waiting-stuck-split.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47027-PROOF',
  title: 'Review waiting and stuck counts and same-head landing evidence',
  async run(ctx) {
    const replay = await judge[0]!.run(ctx);
    if (!replay.ok) return replay;

    const pr: PrInfo = {
      number: 47027, head: 'b'.repeat(40), base: 'main', draft: false, state: 'OPEN',
      title: 'Verify review waiting and stuck counts', author: 'fixture',
      files: ['src/ux-sim/sim-world/judge/review-waiting-stuck-split.ts'],
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: pr.head, host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/goal-land-repair-47027-proof.test.ts'], focusedExit: 0,
    };
    const attempts: string[] = [];
    const tick = async (name: string, receipt: Receipt | null, fail = 0) => {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const result = await tickLand({
        stateRoot, now: () => new Date('2026-12-17T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => receipt, olderReceiptHead: () => null,
        focused: () => ({ pass: 1, fail }), security: () => [],
        land: async () => { attempts.push(name); return name === 'ratchet' ? { rc: 6, text: 'STOP preflight rc=1' } : { rc: 0, text: '' }; },
        post: () => {}, record: () => {},
      });
      if (result.error) throw new Error(result.error);
      if (name === 'ratchet' || name === 'repaired') {
        const row = readLedger(stateRoot).reverse().find(r => r.pr === pr.number && r.head === pr.head && (r.event === 'refused' || r.event === 'landed'));
        return { action: row?.event, cls: row?.cls };
      }
      return result.decisions.find(d => d.pr === pr.number && d.head === pr.head);
    };
    const missing = await tick('missing', null);
    const mismatch = await tick('mismatch', { ...green, head: 'a'.repeat(40) });
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const failing = await tick('failing', green, 1);
    const ratchet = await tick('ratchet', green);
    const repaired = await tick('repaired', green);
    const outcomes = { missing, mismatch, conflict, failing, ratchet, repaired, attempts };
    ctx.recorder.event('land.repair.admission', outcomes);
    return missing?.action === 'wait' && missing.cls === 'no-receipt'
      && mismatch?.action === 'wait' && mismatch.cls === 'no-receipt'
      && conflict?.cls === 'merge-conflict' && failing?.cls === 'baseline-failing-focused'
      && ratchet?.action === 'refused' && ratchet.cls === 'ratchet-preflight'
      && repaired?.action === 'landed' && attempts.join(',') === 'ratchet,repaired'
      ? { ok: true }
      : { ok: false, reason: 'Unexpected receipt admission', diff: JSON.stringify(outcomes) };
  },
}];
