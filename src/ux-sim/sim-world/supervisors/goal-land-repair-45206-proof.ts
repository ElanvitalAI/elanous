import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45206-PROOF',
  title: 'The launchd repair needs a green receipt for the current head',
  async run(ctx) {
    const pr: PrInfo = {
      number: 45206, head: 'b'.repeat(40), base: 'main', draft: false, state: 'OPEN',
      title: 'Launchd timeout kill grace', author: 'fixture', files: ['src/auth/launchd.ts'],
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: pr.head, host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/launchd-timeout-kill.test.ts'], focusedExit: 0,
    };
    const measure = async (name: string, receipt: Receipt | null, fail = 0, olderHead: string | null = null) => {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-14T00:00:00Z'), mode: 'shadow', slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => receipt, olderReceiptHead: () => olderHead,
        focused: () => ({ pass: 1, fail }), security: () => [],
        land: async () => { throw new Error('The fixture may not merge a PR'); },
        post: () => {}, record: () => {},
      };
      const { decisions } = await tickLand(deps);
      return decisions.find(decision => decision.pr === pr.number && decision.head === pr.head);
    };
    const missing = await measure('missing', null);
    const stale = await measure('stale', null, 0, 'a'.repeat(40));
    const conflict = await measure('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await measure('red', green, 1);
    const repaired = await measure('repaired', green);
    const outcomes = { missing, stale, conflict, red, repaired };
    ctx.recorder.event('land.repair.admission', outcomes);
    return missing?.cls === 'no-receipt' && stale?.cls === 'stale-head'
      && conflict?.cls === 'merge-conflict' && red?.cls === 'baseline-failing-focused'
      && repaired?.action === 'wait' && repaired.cls === 'review-required'
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(outcomes) };
  },
}];
