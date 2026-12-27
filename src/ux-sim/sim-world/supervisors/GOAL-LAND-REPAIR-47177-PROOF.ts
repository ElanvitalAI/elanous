import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { contractRoundTrip } from './release-cli-contract-cell-roundtrip-test.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 47177;
const HEAD = '47177'.padEnd(40, 'a');
const FILES = ['src/cli/release-cli.test.ts', 'src/release-loop/feature-store.ts'];

function makePr(): PrInfo {
  return { number: PR, head: HEAD, base: 'main', draft: false, state: 'OPEN', title: 'fleet proposal for #47177', author: 'OP', files: FILES,
    headRef: 'fleet/proposal-47177-cad6cac72cf7' };
}

function makeReceipt(root: string, red?: Receipt['red']): Receipt {
  return { dir: join(root, `47177-${HEAD.slice(0, 12)}-sim`), rawDir: root, host: 'sim-land', head: HEAD,
    focused: ['src/cli/release-cli.test.ts', 'src/release-loop/feature-store.test.ts'], focusedExit: 0,
    contractScenes: 'green', ...(red ? { red } : {}) };
}

async function runTick(root: string, receipt: Receipt, land: (pr: PrInfo, receipt: Receipt) => Promise<{ rc: number; text: string }>) {
  const pr = makePr();
  const deps: LandDeps = {
    now: () => new Date('2026-12-25T00:00:00Z'), stateRoot: root, mode: 'live', synthetic: true, slots: 1,
    listPrs: async () => [pr], prNow: async () => pr,
    receipt: (_number, head) => head === HEAD ? receipt : null,
    olderReceiptHead: () => null, focused: () => ({ pass: 2, fail: 0 }), security: () => [],
    land, post: () => {}, record: () => {},
  };
  return tickLand(deps);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47177-PROOF',
  title: 'PR #47177 keeps both contract behaviours, refuses a conflicting head, and lands once on a same-head green receipt',
  async run(ctx) {
    const contractRoot = join(ctx.universeRoot, 'contract-roundtrip');
    const roundTrip = await contractRoundTrip(contractRoot);
    const contractKept = isDeepStrictEqual(roundTrip.contract, roundTrip.original)
      && isDeepStrictEqual(roundTrip.moved?.contract, roundTrip.original)
      && isDeepStrictEqual(roundTrip.exported?.contract, roundTrip.original)
      && !roundTrip.leftBehind;

    const repairedRoot = join(ctx.universeRoot, 'repaired-land-tick');
    let landCalls = 0;
    const repaired = await runTick(repairedRoot, makeReceipt(repairedRoot), async (_pr, receipt) => {
      landCalls++;
      return receipt.head === HEAD ? { rc: 0, text: 'merged #47177 at same head' } : { rc: 7, text: 'STOP merge rc=1' };
    });
    const repairedDecision = repaired.decisions.find(d => d.pr === PR);
    const landedOnce = repaired.landed.includes(PR) && landCalls === 1 && repairedDecision?.action === 'land';

    const conflictRoot = join(ctx.universeRoot, 'conflicting-main');
    const conflict = await runTick(conflictRoot, makeReceipt(conflictRoot, { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' }),
      async () => ({ rc: 0, text: 'must not run after merge-main conflict' }));
    const conflictDecision = conflict.decisions.find(d => d.pr === PR);
    const conflictHeld = conflictDecision?.action === 'refuse' && conflictDecision.cls === 'merge-conflict' && conflict.landed.length === 0;

    const evidence = { contractKept, landedOnce, conflictHeld, repaired: repairedDecision?.why ?? null, conflict: conflictDecision?.why ?? null };
    ctx.recorder.event('land-repair-47177.proof', evidence);
    return contractKept && landedOnce && conflictHeld ? { ok: true } : simWorldFailure(JSON.stringify(evidence), 'contract behaviours kept, conflict refused, and same-head green landed once');
  },
}];
