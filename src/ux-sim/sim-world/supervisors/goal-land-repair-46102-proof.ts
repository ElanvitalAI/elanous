import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as lockScenes } from '../graph/graph-runner-stale-lock-reclaim.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46102-PROOF',
  title: 'The stale resume-lock repair needs a green receipt for the current head',
  async run(ctx) {
    const recovery = await lockScenes[0]!.run(ctx);
    if (!recovery.ok) return recovery;
    const pr: PrInfo = {
      number: 46102, head: 'b'.repeat(40), base: 'main', draft: false, state: 'OPEN',
      title: 'Reclaim stale graph resume locks', author: 'fixture', files: ['src/graph-runner/runner.ts'],
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: pr.head, host: 'fixture',
      focused: ['src/graph-runner/graph-runs-cli.test.ts'], focusedExit: 0,
    };
    const measure = async (name: string, receipt: Receipt | null, fail = 0, olderHead: string | null = null, draft = false) => {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-14T00:00:00Z'), mode: 'shadow', slots: 1,
        listPrs: async () => [{ ...pr, draft }], prNow: async () => ({ ...pr, draft }),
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
    const draft = await measure('draft', green, 0, null, true);
    const repaired = await measure('repaired', green);
    const outcomes = { missing, stale, conflict, red, draft, repaired };
    ctx.recorder.event('land.repair.admission', outcomes);
    return missing?.cls === 'no-receipt' && stale?.cls === 'stale-head'
      && conflict?.cls === 'merge-conflict' && red?.cls === 'baseline-failing-focused'
      && draft?.action === 'hold'
      && repaired?.action === 'land'
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(outcomes) };
  },
}];
