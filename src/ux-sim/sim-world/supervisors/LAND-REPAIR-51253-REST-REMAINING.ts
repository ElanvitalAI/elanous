import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-51253-REST-REMAINING',
  title: 'Sealed pregate admits only a same-head green receipt',
  async run(ctx) {
    const head = 'b'.repeat(40);
    const oldHead = 'a'.repeat(40);
    const pr: PrInfo = {
      number: 51253,
      head,
      base: 'main',
      draft: false,
      state: 'OPEN',
      title: 'Synthetic sealed pregate repair',
      author: 'fixture',
      files: ['src/fixture.ts'],
    };
    const green: Receipt = {
      dir: ctx.universeRoot,
      rawDir: ctx.universeRoot,
      head,
      host: 'fixture',
      focused: ['src/fixture.test.ts'],
      focusedExit: 0,
    };
    const attempts: string[] = [];
    async function tick(name: string, receipt: Receipt | null, fail = 0) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const result = await tickLand({
        stateRoot,
        now: () => new Date('2026-12-25T00:00:00Z'),
        mode: 'live',
        synthetic: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: () => receipt,
        olderReceiptHead: () => null,
        focused: () => ({ pass: fail ? 0 : 1, fail }),
        security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: '' }; },
        post: () => {},
        record: () => {},
      });
      if (result.error) throw new Error(result.error);
      return {
        decision: result.decisions.find(d => d.pr === 51253),
        landed: readLedger(stateRoot).some(row => row.pr === 51253 && row.event === 'landed'),
      };
    }

    const missing = await tick('missing', null);
    const stale = await tick('stale', { ...green, head: oldHead });
    const failing = await tick('failing', green, 1);
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const accepted = await tick('accepted', green);
    ctx.recorder.event('land.repair.51253', { missing, stale, failing, conflict, accepted, attempts });

    if (missing.decision?.cls !== 'no-receipt'
      || stale.decision?.cls !== 'no-receipt'
      || failing.decision?.cls !== 'baseline-failing-focused'
      || conflict.decision?.cls !== 'merge-conflict'
      || !accepted.landed
      || attempts.join(',') !== 'accepted') {
      return simWorldFailure(JSON.stringify({ missing, stale, failing, conflict, accepted, attempts }),
        'Only the repaired PR head with a green same-head sealed receipt may land');
    }
    return { ok: true };
  },
}];
