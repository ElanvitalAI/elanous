import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import * as landCli from '../../../cli/land-graph-cli.js';
import * as landHosts from '../../../cli/land-graph-hosts.js';
import * as landReplay from '../../../cli/land-graph-replay.js';
import type { SimWorldScenario } from '../types.js';

const PR = 47192;
const HEAD = '47192'.padEnd(40, 'a');
const FOCUSED = ['src/cli/land-graph-cli.ts', 'src/cli/land-graph-cli.test.ts'];

const prInfo: PrInfo = {
  number: PR, head: HEAD, base: 'main', draft: false, state: 'OPEN',
  title: '[OP] HOT-FILE-SPLIT-LAND-GRAPH-CLI-C0C3B2-R2', author: 'DSP', files: FOCUSED,
};

function receipt(root: string, red?: Receipt['red']): Receipt {
  return {
    dir: join(root, `${PR}-${HEAD.slice(0, 12)}-sim`), rawDir: root, host: 'sim-land', head: HEAD,
    focused: FOCUSED, focusedExit: 0, ...(red ? { red } : {}),
  };
}

async function runTick(root: string, current: Receipt, land: (pr: PrInfo, got: Receipt) => Promise<{ rc: number; text: string }>) {
  mkdirSync(root, { recursive: true });
  const deps: LandDeps = {
    now: () => new Date('2026-12-26T00:00:00Z'), stateRoot: root, mode: 'live', synthetic: true, slots: 1,
    listPrs: async () => [prInfo], prNow: async () => prInfo,
    receipt: (_number, head) => head === HEAD ? current : null,
    olderReceiptHead: () => null, focused: () => ({ pass: 16, fail: 0 }), security: () => [],
    land, post: () => {}, record: () => {},
  };
  return tickLand(deps);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47192-PROOF',
  title: 'PR #47192 keeps the host and replay split, refuses a main conflict, and lands once on a same-head green receipt',
  async run(ctx) {
    const lane = landCli.ratchetEnv(['lane-a', 'lane-b'], 1);
    const replayDir = join(ctx.universeRoot, 'replay');
    mkdirSync(replayDir, { recursive: true });
    writeFileSync(join(replayDir, 'coach-land-47192.out'), 'starting');
    writeFileSync(join(replayDir, 'coach-land-47192b.out'), '· rc=0 · MERGED');
    const replay = landCli.replayDay(replayDir, () => FOCUSED);
    const splitKept = landCli.ratchetEnv === landHosts.ratchetEnv
      && landCli.replayDay === landReplay.replayDay
      && lane.LAND_RATCHET_HOST === 'lane-b'
      && replay.length === 1
      && replay[0]?.actual === 'MERGED';

    let landCalls = 0;
    const conflict = await runTick(
      join(ctx.universeRoot, 'e1-conflict'),
      receipt(join(ctx.universeRoot, 'e1-conflict'), { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' }),
      async () => { landCalls++; return { rc: 0, text: 'must not land a conflicted head' }; },
    );
    const conflictDecision = conflict.decisions.find(d => d.pr === PR);
    const conflictHeld = conflictDecision?.action === 'refuse'
      && conflictDecision.cls === 'merge-conflict'
      && conflict.landed.length === 0;

    const repaired = await runTick(
      join(ctx.universeRoot, 'u1-repaired'),
      receipt(join(ctx.universeRoot, 'u1-repaired')),
      async (_pr, got) => { landCalls++; return got.head === HEAD ? { rc: 0, text: `merged #${PR} at same head` } : { rc: 1, text: 'wrong head' }; },
    );
    const repairedDecision = repaired.decisions.find(d => d.pr === PR);
    const sameHeadLanded = repaired.landed.includes(PR)
      && repairedDecision?.action === 'land'
      && landCalls === 1;

    ctx.recorder.event('land-repair.47192', {
      splitKept, lane, replay,
      conflict: { action: conflictDecision?.action, cls: conflictDecision?.cls },
      repaired: { action: repairedDecision?.action, landed: repaired.landed, calls: landCalls },
    });
    return splitKept && conflictHeld && sameHeadLanded
      ? { ok: true }
      : { ok: false, reason: 'repair proof mismatch', diff: JSON.stringify({ splitKept, conflict, repaired, landCalls }) };
  },
}];
