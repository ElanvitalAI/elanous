import { resolve, join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49301-PROOF',
  title: 'Isolation gate and same-head landing admission for PR #49301',
  async run(ctx) {
    // The sealed failure ran the no-argument gate on the integrated tree.
    const gate = Bun.spawnSync(['bun', 'scripts/ci-isolation-hardcode-gate.ts'], {
      cwd: resolve(import.meta.dir, '../../../..'), stdout: 'pipe', stderr: 'pipe',
    });
    if (gate.exitCode !== 0 || !gate.stdout.toString().includes('[isolation-gate] PASS')) {
      return simWorldFailure('C1: integrated isolation gate failed', gate.stderr.toString() + gate.stdout.toString());
    }

    // Receipt and GitHub are external fixtures. This is not an actual pregate receipt.
    const head = '28ede4f7333ff35fafa840c91a15188e97880828';
    const old = '3b322979098f56373c1bae7612d14f75cd73401d';
    const pr: PrInfo = { number: 49301, head, base: 'main', draft: false, state: 'OPEN',
      title: 'SPOT-FIXED-READINESS-DIFF', author: 'fixture', files: ['scripts/ci-isolation-hardcode-gate.test.ts'] };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture',
      focused: ['scripts/ci-isolation-hardcode-gate.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    async function tick(name: string, receipt: Receipt | null, older: string | null = null) {
      const stateRoot = join(ctx.universeRoot, name);
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-26T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === 49301 && wanted === head ? receipt : null,
        olderReceiptHead: () => older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      if (result.error) throw new Error(result.error);
      return { decision: result.decisions.find(d => d.pr === 49301),
        landed: readLedger(stateRoot).filter(row => row.pr === 49301 && row.event === 'landed') };
    }
    const missing = await tick('missing', null);
    const stale = await tick('stale', null, old);
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    const accepted = await tick('green', green);
    const again = await tick('green', green);
    const observed = { missing, stale, conflict, red, accepted, again, attempts };
    ctx.recorder.event('land.repair.49301', observed);
    if (missing.decision?.cls !== 'no-receipt' || stale.decision?.cls !== 'stale-head'
      || conflict.decision?.cls !== 'merge-conflict' || red.decision?.cls !== 'pregate-red'
      || accepted.decision?.action !== 'land' || accepted.landed.length !== 1 || accepted.landed[0]?.head !== head
      || again.decision !== undefined || again.landed.length !== 1 || attempts.join(',') !== 'green') {
      return simWorldFailure('Landing admission did not preserve same-head evidence', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
