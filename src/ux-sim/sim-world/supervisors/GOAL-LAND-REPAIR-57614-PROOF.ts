// GOAL-LAND-REPAIR-57614-PROOF — sealed wait-line repair, main-red pinning, and same-head landing.
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { findWaitLinesWithoutReason } from '../../../../scripts/ratchets/wait-lines-reason.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 57614;
const OLD_HEAD = '5c04a2cf52775c11828afbff0e6cfedf965e33f7';
const REPAIRED_HEAD = '7ea447f373485a70b7e3c1f6df12c89188d2c7a3';
const ACTUATOR = join(REPO, 'scripts/res/spot-actuator.sh');
const WAIT = '    timeout "$remaining" sleep 2 || return 0';
const ORIGINAL_WAIT = '    sleep $(( left < 2 ? left : 2 ))';
const REASON = '    # Allow tailnet logout to propagate before checking again, within the remaining deadline.';

const pr = (head: string): PrInfo => ({
  number: PR, head, base: 'main', draft: false, state: 'OPEN', title: 'CORE-FINDINGS-SCRIPTS repair', author: 'fixture',
  files: ['scripts/res/spot-actuator.sh', 'scripts/ci-public-export-import-gate.ts'],
});

const receipt = (head: string, red?: Receipt['red']): Receipt => ({
  dir: `/r/${PR}-${head.slice(0, 12)}`, rawDir: `/raw/${PR}`, head, host: 'fixture', focused: ['scripts/ratchets/wait-lines-reason.test.ts'], focusedExit: 0,
  ...(red ? { red } : {}),
});

function diffFor(lines: string): string {
  return `diff --git a/scripts/res/spot-actuator.sh b/scripts/res/spot-actuator.sh\n--- a/scripts/res/spot-actuator.sh\n+++ b/scripts/res/spot-actuator.sh\n@@ -109,1 +109,2 @@\n+${lines}\n`;
}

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
  id: 'GOAL-LAND-REPAIR-57614-PROOF',
  title: 'PR #57614 clears the wait-line ratchet, pins main conflicts and red receipts, and lands once on same-head green',
  async run(ctx) {
    const source = readFileSync(ACTUATOR, 'utf8');
    if (!source.includes(REASON) || !source.includes(`${REASON}\n${WAIT}`)) {
      return simWorldFailure('the repaired tailnet wait has no adjacent reason', ACTUATOR);
    }
    const good = findWaitLinesWithoutReason(diffFor(`${REASON}\n${ORIGINAL_WAIT}`));
    const bad = findWaitLinesWithoutReason(diffFor(ORIGINAL_WAIT));
    if (good.length !== 0 || bad.length !== 1 || bad[0]?.file !== 'scripts/res/spot-actuator.sh') {
      return simWorldFailure(JSON.stringify({ good, bad }), 'the sealed wait-line gate must accept the reason and reject its removal');
    }

    const conflict = await redTick(ctx, 'merge-main-conflict', { failed: [{ name: 'merge-main', exit: 1 }] });
    const red = await redTick(ctx, 'rules-ratchet-red', { failed: [{ name: 'rules-and-ratchets', exit: 1 }] });
    if (conflict.decision?.cls !== 'merge-conflict' || conflict.lands !== 0 || red.decision?.cls !== 'pregate-red' || red.lands !== 0) {
      return simWorldFailure(JSON.stringify({ conflict, red }), 'main conflicts and sealed pregate red must remain pinned');
    }

    const world = new LandWorld(ctx.seed, {}, 1, 'live');
    try {
      world.add({ number: PR, head: REPAIRED_HEAD, receiptHead: OLD_HEAD, files: pr(REPAIRED_HEAD).files });
      await world.tick();
      if (world.lastClass(PR) !== 'stale-head' || world.merges.size !== 0) return simWorldFailure('the old receipt was admitted for the repaired head');
      world.prs.get(PR)!.receiptHead = REPAIRED_HEAD;
      await world.tick();
      await world.tick();
      if (world.merges.get(PR) !== 1 || world.violations.length > 0) {
        return simWorldFailure(JSON.stringify({ merges: [...world.merges], violations: world.violations }), 'same-head green must land once across repeated ticks');
      }
      ctx.recorder.event('land.repair.57614.proof', {
        pr: PR, repairedHead: REPAIRED_HEAD, oldHead: OLD_HEAD, conflict: conflict.decision?.cls, red: red.decision?.cls,
        mergeCount: world.merges.get(PR), waitReason: true,
      });
      return { ok: true };
    } finally {
      world.dispose();
      rmSync(join(ctx.universeRoot, 'merge-main-conflict'), { recursive: true, force: true });
      rmSync(join(ctx.universeRoot, 'rules-ratchet-red'), { recursive: true, force: true });
    }
  },
}];
