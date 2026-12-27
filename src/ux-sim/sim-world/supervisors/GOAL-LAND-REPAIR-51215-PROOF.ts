// GOAL-LAND-REPAIR-51215-PROOF — the PWA loading line stays neutral until its first answer,
// main conflicts and red receipts stay pinned, and only a same-head green receipt lands once.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { healthStrip, type HomeBody } from '../../../../apps/pwa/src/lib/desktop-home.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 51215;
const OLD_HEAD = 'edadfcbe5c809f3dee497d54f788a10960472e55';
const REPAIRED_HEAD = '88b60b12d3be715b2b839c7367f3ab8e15fbf5a4';

const answered: HomeBody = {
  ok: true,
  at: '2026-12-26T00:00:00.000Z',
  needsYou: { source: 'decisions', ok: true, items: [], total: 0 },
  working: {
    workers: { source: 'worker-registry', ok: true, items: [], total: 0 },
    elans: { source: 'elan-ledger', ok: true, items: [], total: 0 },
  },
  noticed: { source: null, ok: true, items: [], total: 0 },
};

const pr = (head: string): PrInfo => ({
  number: PR, head, base: 'main', draft: false, state: 'OPEN', title: 'fix(pwa): keep home on a loading line until the first answer', author: 'fixture',
  files: ['apps/pwa/src/components/home/DesktopHome.tsx', 'apps/pwa/src/lib/desktop-home.ts'],
});

const receipt = (head: string, red?: Receipt['red']): Receipt => ({
  dir: `/r/${PR}-${head.slice(0, 12)}`, rawDir: `/raw/${PR}`, head, host: 'fixture',
  focused: ['apps/pwa/src/components/home/DesktopHome.test.tsx'], focusedExit: 0,
  ...(red ? { red } : {}),
});

async function redTick(ctx: Parameters<SimWorldScenario['run']>[0], name: string, red: NonNullable<Receipt['red']>) {
  const stateRoot = join(ctx.universeRoot, name);
  mkdirSync(stateRoot, { recursive: true });
  let lands = 0;
  const deps: LandDeps = {
    stateRoot, now: () => new Date('2026-12-26T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
    listPrs: async () => [pr(REPAIRED_HEAD)], prNow: async () => pr(REPAIRED_HEAD), receipt: () => receipt(REPAIRED_HEAD, red),
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => { lands += 1; return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {},
  };
  const result = await tickLand(deps);
  return { decision: result.decisions.find(d => d.pr === PR), lands };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51215-PROOF',
  title: 'PR #51215 preserves loading and refusal behaviour and lands only on a same-head green receipt',
  async run(ctx) {
    const loading = healthStrip(null, null, 15, 'loading')[0];
    const running = healthStrip(answered, null, 15, 'answered')[0];
    const refused = healthStrip(null, null, 15, 'refused')[0];
    if (loading?.label !== 'Looking at what is going on…' || loading.status !== 'idle'
      || running?.label !== 'Elanous is running' || refused?.label !== "Can't reach Elanous" || refused.status !== 'need') {
      return simWorldFailure(JSON.stringify({ loading, running, refused }), 'the repaired Home states do not preserve loading, running, and refusal behaviour');
    }

    const conflict = await redTick(ctx, 'merge-main-conflict', { failed: [{ name: 'merge-main', exit: 1 }] });
    const red = await redTick(ctx, 'pregate-red', { failed: [{ name: 'rules-and-ratchets', exit: 1 }] });
    if (conflict.decision?.cls !== 'merge-conflict' || conflict.lands !== 0 || red.decision?.cls !== 'pregate-red' || red.lands !== 0) {
      return simWorldFailure(JSON.stringify({ conflict, red }), 'main conflicts and red receipts must stay pinned');
    }

    const world = new LandWorld(ctx.seed, {}, 1, 'live');
    try {
      world.add({ number: PR, head: REPAIRED_HEAD, receiptHead: OLD_HEAD, files: pr(REPAIRED_HEAD).files });
      await world.tick();
      if (world.lastClass(PR) !== 'stale-head' || world.merges.size !== 0) {
        return simWorldFailure('the old receipt was admitted for the repaired head');
      }
      world.prs.get(PR)!.receiptHead = undefined;
      await world.tick();
      if (world.lastClass(PR) !== 'no-receipt' || world.merges.size !== 0) {
        return simWorldFailure('a missing same-head receipt was admitted');
      }
      world.prs.get(PR)!.receiptHead = REPAIRED_HEAD;
      await world.tick();
      await world.tick();
      if (world.merges.get(PR) !== 1 || world.violations.length > 0) {
        return simWorldFailure(JSON.stringify({ merges: [...world.merges], violations: world.violations }), 'same-head green must land once across repeated ticks');
      }
      ctx.recorder.event('land.repair.51215.proof', {
        pr: PR, oldHead: OLD_HEAD, repairedHead: REPAIRED_HEAD,
        loading: loading?.label, running: running?.label, refused: refused?.label,
        conflict: conflict.decision?.cls, red: red.decision?.cls, mergeCount: world.merges.get(PR),
      });
      return { ok: true };
    } finally {
      world.dispose();
      rmSync(join(ctx.universeRoot, 'merge-main-conflict'), { recursive: true, force: true });
      rmSync(join(ctx.universeRoot, 'pregate-red'), { recursive: true, force: true });
    }
  },
}];
