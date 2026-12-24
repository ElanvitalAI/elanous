import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-53209-REST-REMAINING',
  title: 'The repaired HQ backup head is admitted only with its own green receipt',
  async run(ctx) {

    const oldHead = '1b3b6c3eebc2d78fb1ed6f447aa79e38fc931af9';
    const repaired = 'b'.repeat(40); // Synthetic head; this is not an actual pregate receipt.
    const pr: PrInfo = { number: 53209, head: repaired, base: 'main', draft: false, state: 'OPEN',
      title: 'HQ backup T2 gets its turn', author: 'fixture', files: ['scripts/hq-survival-backup.sh'] };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: repaired,
      host: 'fixture', focused: ['scripts/hq-backup-chain.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    async function tick(name: string, receipt: Receipt | null, fail = 0) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const result = await tickLand({
        stateRoot, now: () => new Date('2026-12-23T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => receipt, olderReceiptHead: () => null,
        focused: () => ({ pass: fail ? 0 : 1, fail }), security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: '' }; },
        post: () => {}, record: () => {},
      });
      if (result.error) throw new Error(result.error);
      return { decision: result.decisions.find(d => d.pr === 53209),
        row: readLedger(stateRoot).find(r => r.pr === 53209 && r.event === 'landed') };
    }
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const failing = await tick('failing', green, 1);
    const stale = await tick('stale', { ...green, head: oldHead });
    const accepted = await tick('accepted', green);
    ctx.recorder.event('land.repair.53209', { conflict, failing, stale, accepted, attempts });
    if (conflict.decision?.cls !== 'merge-conflict' || failing.decision?.cls !== 'baseline-failing-focused'
      || stale.decision?.cls !== 'no-receipt' || accepted.row?.event !== 'landed'
      || attempts.join(',') !== 'accepted') {
      return simWorldFailure(JSON.stringify({ conflict, failing, stale, accepted, attempts }),
        'Only the repaired head with a green same-head receipt may land');
    }
    return { ok: true };
  },
}];
