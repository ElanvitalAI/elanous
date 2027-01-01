// GOAL-LAND-REPAIR-56418-PROOF — sealed wait-line repair, main-red/conflict pinning, and same-head landing.
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { findWaitLinesWithoutReason } from '../../../../scripts/ratchets/wait-lines-reason.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 56418;
const OLD_HEAD = '7768479d4fdec7b098f8f7892e4be72a42fe9193';
const REPAIRED_HEAD = '446ccd4cdb3f062c6d8f4f4f2b4efcec5f13bb6a';
const CONSENT_FILE = join(REPO, 'apps/desktop/src/remote-support-consent.ts');
const WAIT_LINE = [
  '        timer = setTimeout(() => {',
  '          controller.abort();',
  "          resolve('timeout');",
  '        }, timeoutMs);',
].join('\n');
const REASON = '        // Fail closed when the consent or elevation prompt exceeds timeoutMs and abort the pending prompt.';

const pr = (head: string): PrInfo => ({
  number: PR,
  head,
  base: 'main',
  draft: false,
  state: 'OPEN',
  title: 'LAND-REPAIR-56418 remote-support-consent wait-line repair',
  author: 'fixture',
  files: ['apps/desktop/src/remote-support-consent.ts', 'apps/desktop/src/remote-support-consent.test.ts'],
});

const receipt = (head: string, red?: Receipt['red']): Receipt => ({
  dir: `/r/${PR}-${head.slice(0, 12)}`,
  rawDir: `/raw/${PR}`,
  head,
  host: 'fixture',
  focused: ['scripts/ratchets/wait-lines-reason.test.ts', 'apps/desktop/src/remote-support-consent.test.ts'],
  focusedExit: 0,
  ...(red ? { red } : {}),
});

function diffFor(lines: string): string {
  const body = [
    '      new Promise<PromptDecision>(resolve => {',
    lines,
    '      }),',
  ].join('\n');
  return `diff --git a/apps/desktop/src/remote-support-consent.ts b/apps/desktop/src/remote-support-consent.ts\n--- a/apps/desktop/src/remote-support-consent.ts\n+++ b/apps/desktop/src/remote-support-consent.ts\n@@ -199,1 +199,7 @@\n+${body.split('\n').join('\n+')}\n`;
}

async function redTick(ctx: Parameters<SimWorldScenario['run']>[0], name: string, red: NonNullable<Receipt['red']>) {
  const stateRoot = join(ctx.universeRoot, name);
  mkdirSync(stateRoot, { recursive: true });
  let lands = 0;
  const deps: LandDeps = {
    stateRoot,
    now: () => new Date('2026-12-28T00:00:00Z'),
    mode: 'live',
    synthetic: true,
    slots: 1,
    listPrs: async () => [pr(REPAIRED_HEAD)],
    prNow: async () => pr(REPAIRED_HEAD),
    receipt: () => receipt(REPAIRED_HEAD, red),
    olderReceiptHead: () => null,
    focused: () => ({ pass: 1, fail: 0 }),
    security: () => [],
    land: async () => { lands += 1; return { rc: 0, text: 'merged' }; },
    post: () => {},
    record: () => {},
  };
  const result = await tickLand(deps);
  return { decision: result.decisions.find(d => d.pr === PR), lands };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56418-PROOF',
  title: 'PR #56418 clears the wait-line ratchet, pins main conflicts and red receipts, and lands once on same-head green',
  async run(ctx) {
    const source = readFileSync(CONSENT_FILE, 'utf8');
    if (!source.includes(REASON) || !source.includes(`${REASON}\n${WAIT_LINE}`)) {
      return simWorldFailure('the repaired consent timeout timer has no adjacent reason comment', CONSENT_FILE);
    }
    const good = findWaitLinesWithoutReason(diffFor(`${REASON}\n${WAIT_LINE}`));
    const bad = findWaitLinesWithoutReason(diffFor(WAIT_LINE));
    if (good.length !== 0 || bad.length !== 1 || bad[0]?.file !== 'apps/desktop/src/remote-support-consent.ts') {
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
      if (world.lastClass(PR) !== 'stale-head' || world.merges.size !== 0) {
        return simWorldFailure('the old receipt was admitted for the repaired head');
      }
      world.prs.get(PR)!.receiptHead = REPAIRED_HEAD;
      await world.tick();
      await world.tick();
      if (world.merges.get(PR) !== 1 || world.violations.length > 0) {
        return simWorldFailure(JSON.stringify({ merges: [...world.merges], violations: world.violations }), 'same-head green must land once across repeated ticks');
      }
      ctx.recorder.event('land.repair.56418.proof', {
        pr: PR,
        repairedHead: REPAIRED_HEAD,
        oldHead: OLD_HEAD,
        conflict: conflict.decision?.cls,
        red: red.decision?.cls,
        mergeCount: world.merges.get(PR),
        waitReason: true,
      });
      return { ok: true };
    } finally {
      world.dispose();
      rmSync(join(ctx.universeRoot, 'merge-main-conflict'), { recursive: true, force: true });
      rmSync(join(ctx.universeRoot, 'rules-ratchet-red'), { recursive: true, force: true });
    }
  },
}];
