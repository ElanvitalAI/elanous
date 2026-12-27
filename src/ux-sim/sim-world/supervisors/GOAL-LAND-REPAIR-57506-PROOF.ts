// GOAL-LAND-REPAIR-57506-PROOF — PR #57506 keeps both capture behaviours and lands once on a same-head green receipt.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 57506;
const OLD_HEAD = '0a2d9965a77720caf060abb2eeca80b707f31091';
const REPAIRED_HEAD = '7872ca809d659bdca2542a2120d0ad6e347ecde3';

const pr: PrInfo = {
  number: PR, head: REPAIRED_HEAD, base: 'main', draft: false, state: 'OPEN',
  title: 'FU-MAIN-44AA78142B36BF5C930C — frame log diagnosis repair', author: 'fixture',
  files: ['src/capture/frame-log-diagnosis.ts', 'src/nexus/index.ts'],
};

const green: Receipt = {
  dir: `/r/${PR}-${REPAIRED_HEAD.slice(0, 12)}`, rawDir: `/raw/${PR}`, head: REPAIRED_HEAD,
  host: 'fixture', focused: ['src/capture/frame-log-diagnosis.test.ts'], focusedExit: 0,
};

async function tick(
  ctx: Parameters<SimWorldScenario['run']>[0],
  name: string,
  receipt: Receipt | null,
  olderReceiptHead: string | null = null,
  red: Receipt['red'] | undefined = undefined,
) {
  const stateRoot = join(ctx.universeRoot, name);
  mkdirSync(stateRoot, { recursive: true });
  let attempts = 0;
  const deps: LandDeps = {
    stateRoot, now: () => new Date('2026-12-26T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
    listPrs: async () => [pr], prNow: async () => pr,
    receipt: (number, wanted) => number === PR && wanted === REPAIRED_HEAD ? (red ? { ...receipt!, red } : receipt) : null,
    olderReceiptHead: () => olderReceiptHead,
    focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => { attempts += 1; return { rc: 0, text: 'merged' }; },
    post: () => {}, record: () => {},
  };
  const result = await tickLand(deps);
  const decision = result.decisions.find(row => row.pr === PR);
  const landed = readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed');
  return { result, decision, landed, attempts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57506-PROOF',
  title: 'PR #57506 keeps capture diagnosis wired after the main merge and lands once on same-head green',
  async run(ctx) {
    const diagnosis = readFileSync(join(REPO, 'src/capture/frame-log-diagnosis.ts'), 'utf8');
    const nexus = readFileSync(join(REPO, 'src/nexus/index.ts'), 'utf8');
    if (diagnosis.includes('startFrameLogDiagnosisPoller') || !nexus.includes('pollFrameLogDiagnosis') || !nexus.includes('stopFrameLogDiagnosis')) {
      return { ok: false, diff: 'merged head does not keep the synchronous diagnosis path and shutdown cleanup' };
    }

    const conflict = await tick(ctx, 'merge-main-conflict', green, null, { failed: [{ name: 'merge-main', exit: 1 }] });
    const red = await tick(ctx, 'pregate-red', green, null, { failed: [{ name: 'rules-and-ratchets', exit: 1 }] });
    if (conflict.decision?.cls !== 'merge-conflict' || red.decision?.cls !== 'pregate-red' || conflict.attempts !== 0 || red.attempts !== 0) {
      return { ok: false, diff: `E1 admission: conflict=${JSON.stringify(conflict.decision)} red=${JSON.stringify(red.decision)}` };
    }

    const stale = await tick(ctx, 'stale-receipt', null, OLD_HEAD);
    if (stale.decision?.cls !== 'stale-head' || stale.attempts !== 0) {
      return { ok: false, diff: `stale receipt admission: ${JSON.stringify(stale.decision)}` };
    }

    const accepted = await tick(ctx, 'green', green);
    const acceptedAgain = await tick(ctx, 'green', green);
    if (accepted.decision?.action !== 'land' || accepted.landed?.head !== REPAIRED_HEAD || acceptedAgain.decision !== undefined || accepted.attempts + acceptedAgain.attempts !== 1) {
      return { ok: false, diff: `green admission: first=${JSON.stringify(accepted.decision)} second=${JSON.stringify(acceptedAgain.decision)}` };
    }

    ctx.recorder.event('land.repair.57506.proof', {
      pr: PR, oldHead: OLD_HEAD, repairedHead: REPAIRED_HEAD,
      conflict: conflict.decision?.cls, pregateRed: red.decision?.cls, stale: stale.decision?.cls,
      landedHead: accepted.landed?.head, attempts: accepted.attempts + acceptedAgain.attempts,
    });
    return { ok: true };
  },
}];
