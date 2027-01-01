import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-LAND-REPAIR-57484-PROOF';
const head = '5'.repeat(40);
const oldHead = '6'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'PR 57484 keeps both behaviours and lands only from a same-head green receipt',
  async run(ctx) {
    const root = join(ctx.universeRoot, `land-repair-57484-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const world = new LandWorld(ctx.seed, {}, 1, 'live');
    try {
      const source = readFileSync(resolve(import.meta.dir, '../../../../apps/desktop/src/env-restore.ts'), 'utf8');
      if (/^(?:<<<<<<<|=======|>>>>>>>)/m.test(source)) return simWorldFailure('env-restore.ts still has conflict markers');
      if (!source.includes('restoreNewDeviceEnvironment') || !source.includes('readRestoreSummary')) {
        return simWorldFailure('the repaired ENV-RESTORE implementation is missing one of its exported behaviours');
      }

      const pr: PrInfo = {
        number: 57484, head, base: 'main', draft: false, state: 'OPEN', title: 'ENV-RESTORE-NEW-DEVICE repair', author: 'fixture',
        files: ['apps/desktop/src/env-restore.ts'],
      };
      const green: Receipt = {
        dir: root, rawDir: root, head, host: 'fixture', focused: ['apps/desktop/src/env-restore.test.ts'], focusedExit: 0,
      };
      let receipt: Receipt | null = green;
      let olderHead: string | null = null;
      let lands: number = 0;
      const landCount = (): number => lands;
      const deps = (name: string): LandDeps => ({
        stateRoot: join(root, name), now: () => new Date('2026-12-26T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt, olderReceiptHead: () => olderHead,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { lands++; return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {},
      });

      receipt = { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } };
      const conflict = await tickLand(deps('merge-conflict'));
      if (conflict.decisions.find(d => d.pr === 57484)?.cls !== 'merge-conflict' || landCount() !== 0) {
        return simWorldFailure(`conflict was not pinned: ${JSON.stringify(conflict.decisions)}`);
      }
      receipt = { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } };
      const red = await tickLand(deps('changed-tsc'));
      if (red.decisions.find(d => d.pr === 57484)?.cls !== 'pregate-red' || landCount() !== 0) {
        return simWorldFailure(`red receipt was not pinned: ${JSON.stringify(red.decisions)}`);
      }
      receipt = null;
      olderHead = oldHead;
      const stale = await tickLand(deps('stale'));
      if (stale.decisions.find(d => d.pr === 57484)?.cls !== 'stale-head' || landCount() !== 0) {
        return simWorldFailure(`stale receipt was not pinned: ${JSON.stringify(stale.decisions)}`);
      }
      receipt = green;
      olderHead = null;
      const accepted = await tickLand(deps('accepted'));
      const row = readLedger(join(root, 'accepted')).find(r => r.pr === 57484 && r.event === 'landed');
      if (accepted.decisions.find(d => d.pr === 57484)?.action !== 'land' || row?.head !== head || landCount() !== 1) {
        return simWorldFailure(`same-head green receipt did not land once: ${JSON.stringify({ decisions: accepted.decisions, row, lands })}`);
      }

      const worldPr = world.add({ number: 57484, head, receiptHead: oldHead, files: pr.files });
      await world.tick();
      if (world.lastClass(57484) !== 'stale-head' || world.merges.size !== 0) return simWorldFailure('the world accepted a stale receipt');
      worldPr.receiptHead = head;
      await world.tick();
      await world.tick();
      if (world.merges.get(57484) !== 1 || world.violations.length) {
        return simWorldFailure(`repeated ticks did not land exactly once: ${JSON.stringify(world.violations)}`);
      }
      ctx.recorder.event('land.repair.57484.proof', {
        conflict: 'merge-conflict', red: 'pregate-red', stale: 'stale-head', landedHead: row.head, merges: lands,
      });
      return { ok: true };
    } finally {
      world.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
