import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { FAST_CHECKS } from '../../../land-graph/train/fast-lane.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { simWorldScenarios as pulseScenes } from './pulse-cut-by-trigger-says-step-rest-u1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58707-PROOF',
  title: 'Both pulse timeout scenes survive the landing repair',
  async run(ctx) {
    execFileSync('git', ['merge-base', '--is-ancestor', 'origin/main', 'HEAD']);
    execFileSync('git', ['merge-base', '--is-ancestor', '07e072437583', 'HEAD']);
    const source = readFileSync(resolve('src/ux-sim/sim-world/supervisors/pulse-cut-by-trigger-says-step-rest-u1.ts'), 'utf8');
    for (const assertion of [
      "assert.equal(state.path.at(-1), 'failed', 'trigger must report timeout as failure');",
      "assert.equal(readHeldTick(home, Date.now()), undefined, 'trigger must end the blocked pulse');",
      "assert.equal(rows.length, 1, 'trigger stop must write one timeout record');",
      "assert.equal(rows[0].extra.step, 'synchronous-loop', 'timeout must report the blocked step');",
      "assert.equal(runs.length, 1, 'trigger must start one pulse');",
      "assert.ok(rows[0].extra.elapsedSec < 45, 'trigger must stop before the pulse own cap');",
    ]) assert.ok(source.includes(assertion), `missing original assertion: ${assertion}`);
    for (const id of ['PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-U1', 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-U1-PR-58707', 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-U1-COMMAND-TIMEOUT']) {
      const scene = pulseScenes.find(s => s.id === id);
      assert.ok(scene, `missing scene ${id}`);
      const root = mkdtempSync(join(ctx.universeRoot, 'pulse-proof-'));
      try { assert.deepEqual(await scene.run({ ...ctx, universeRoot: root }), { ok: true }, id); }
      finally { rmSync(root, { recursive: true, force: true }); }
    }
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const observed: string[] = [];
    let landCalls = 0;
    const ports = { ledger: () => {}, systemSharePct: () => 100, unnamedKinds: () => [], landsLeft: () => 1,
      headVerdict: (car: { head: string }) => { observed.push(car.head); return car.head === head ? 'green' as const : 'red' as const; },
      proofOnly: () => null, land: async () => { landCalls++; return { landed: true, detail: 'merged' }; } };
    const old = await landOwned(ports, { pr: 58707, head: '07e072437583' } as never, { checks: FAST_CHECKS, head: '07e072437583' } as never);
    const repaired = await landOwned(ports, { pr: 58707, head } as never, { checks: FAST_CHECKS, head } as never);
    assert.equal(old.landed, false);
    assert.equal(repaired.landed, true);
    assert.deepEqual(observed, ['07e072437583', head]);
    assert.equal(landCalls, 1);
    ctx.recorder.event('land-repair-58707-proof', { observed, landCalls });
    return { ok: true };
  },
}];
