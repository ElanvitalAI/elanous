import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scanTsWaitLinesWithoutReason } from '../../../../scripts/ratchets/wait-lines-reason.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Synthetic landing facts exercise the real admission path; live pregate is measured separately by HQ.
const PR = 59322;
const REPAIRED_HEAD = 'b'.repeat(40);
const OLD_HEAD = 'cadda0553a12ccb11160a30ff8f3a213bc5375bf';
const FLEET_HARNESS = 'src/worker/fleet-child-harness.ts';
const SCENE_TIMEOUT_REASON = '// Bound the scene process lifetime so a hung scene cannot stall the fleet worker.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59322-PROOF',
  title: 'PR #59322 fleet scene timeout carries a ratchet reason and only a green same-head receipt lands once',
  async run(ctx) {
    const repoRoot = resolve(import.meta.dir, '../../../..');
    const source = readFileSync(join(repoRoot, FLEET_HARNESS), 'utf8');
    const lines = source.split('\n');
    let timeoutLine = 0;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (lines[i]?.includes('const timer = setTimeout(')) {
        timeoutLine = i + 1;
        break;
      }
    }
    if (timeoutLine <= 0 || !source.includes(SCENE_TIMEOUT_REASON)) {
      return simWorldFailure('fleet scene timeout or its reason comment is missing', JSON.stringify({ timeoutLine, file: FLEET_HARNESS }));
    }
    const currentOffenders = scanTsWaitLinesWithoutReason(source, FLEET_HARNESS);
    const strippedOffenders = scanTsWaitLinesWithoutReason(source.replace(SCENE_TIMEOUT_REASON, ''), FLEET_HARNESS);
    if (currentOffenders.some(row => row.line === timeoutLine) || !strippedOffenders.some(row => row.line === timeoutLine)) {
      return simWorldFailure('wait-lines-reason gate does not verify the fleet scene timeout reason',
        JSON.stringify({ timeoutLine, currentOffenders, strippedOffenders }));
    }

    const pr: PrInfo = {
      number: PR, head: REPAIRED_HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair PR #59322 rules-and-ratchets failure', author: 'fixture', files: [FLEET_HARNESS],
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture',
      focused: ['scripts/ratchets/wait-lines-reason.test.ts', 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-59322-PROOF.sim.test.ts'],
      focusedExit: 0,
    };
    const attempts: string[] = [];

    async function tick(name: string, receipt: Receipt | null) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-27T05:30:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === PR && receipt?.head === wanted ? receipt : null,
        olderReceiptHead: () => null,
        focused: row => row.focusedExit === 0 ? { pass: 2, fail: 0 } : { pass: 0, fail: 1 },
        security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      return {
        error: result.error,
        decision: result.decisions.find(row => row.pr === PR),
        landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed'),
      };
    }

    const missing = await tick('missing', null);
    const stale = await tick('stale', { ...green, head: OLD_HEAD });
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    const unchecked = await tick('unchecked', { ...green, contractScenes: 'absent' });
    const accepted = await tick('green', green);
    const repeated = await tick('green', green);
    const observed = { timeoutLine, missing, stale, conflict, red, unchecked, accepted, repeated, attempts };
    ctx.recorder.event('land.repair.59322.proof', observed);

    if (missing.error || missing.decision?.cls !== 'no-receipt'
      || stale.error || stale.decision?.cls !== 'no-receipt'
      || conflict.error || conflict.decision?.cls !== 'merge-conflict'
      || red.error || red.decision?.cls !== 'pregate-red'
      || unchecked.error || unchecked.decision?.cls !== 'contract-scene-absent'
      || accepted.error || accepted.decision?.action !== 'land' || accepted.landed?.head !== REPAIRED_HEAD
      || repeated.error || repeated.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure('landing admission differs from the PR #59322 repair contract', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
