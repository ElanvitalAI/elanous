// GOAL-LAND-REPAIR-57811-PROOF — provenance repair plus same-head landing admission.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 57811;
const REPAIRED_HEAD = 'd4b1caffe9e68b4ef4e92af1ce4fa9b6324e3aa4';
const REPAIR_SCENE = resolve(import.meta.dir, '../cli/cli-update-says-where-and-never-lower-rest-remaining.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57811-PROOF',
  title: 'PR #57811 carries state provenance and lands once on a green same-head receipt',
  async run(ctx) {
    const source = readFileSync(REPAIR_SCENE, 'utf8');
    if (!source.includes('ELANOUS_STATE_DIR_SOURCE') || !source.includes('stateDirSourceForChild')) {
      return simWorldFailure('C1 provenance repair missing', REPAIR_SCENE);
    }

    const pr: PrInfo = {
      number: PR, head: REPAIRED_HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'fleet: CLI-UPDATE-SAYS-WHERE-AND-NEVER-LOWER-REST-REMAINING', author: 'fixture',
      files: [
        'src/ux-sim/sim-world/cli/cli-update-says-where-and-never-lower-rest-remaining.ts',
        'src/instance/state-dir-provenance-ratchet.test.ts',
      ],
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture',
      focused: ['src/instance/state-dir-provenance-ratchet.test.ts'], focusedExit: 0,
    };
    const attempts: string[] = [];
    const tick = async (name: string, receipt: Receipt | null, olderReceiptHead: string | null = null) => {
      const stateRoot = join(ctx.universeRoot, name);
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-26T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === PR && wanted === REPAIRED_HEAD ? receipt : null,
        olderReceiptHead: () => olderReceiptHead,
        focused: row => row.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 },
        security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      if (result.error) return { result, decision: undefined, landed: undefined };
      const decision = result.decisions.find(row => row.pr === PR);
      const landed = readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed');
      return { result, decision, landed };
    };

    // E1: main's new definitions can still refuse the repaired head for conflict or red pregate.
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('pregate-red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    if (conflict.decision?.cls !== 'merge-conflict' || red.decision?.cls !== 'pregate-red' || attempts.length !== 0) {
      return simWorldFailure('E1 admission', JSON.stringify({ conflict: conflict.decision, red: red.decision, attempts }));
    }

    // U1: only the repaired head with a green same-head receipt lands, and a second tick is idempotent.
    const accepted = await tick('green', green);
    const acceptedAgain = await tick('green', green);
    if (accepted.decision?.action !== 'land' || accepted.landed?.head !== REPAIRED_HEAD
      || acceptedAgain.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure('U1 admission', JSON.stringify({ first: accepted.decision, second: acceptedAgain.decision, attempts }));
    }

    ctx.recorder.event('land.repair.57811.proof', {
      pr: PR, repairedHead: REPAIRED_HEAD, conflict: conflict.decision?.cls,
      pregateRed: red.decision?.cls, accepted: accepted.decision?.action,
      landedHead: accepted.landed?.head, attempts,
    });
    return { ok: true };
  },
}];
