import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as fleetRefusalScenarios } from './FLEET-REFUSAL-NAMES-CAUSE.js';
import type { SimWorldScenario } from '../types.js';

// This scene exercises PR #60793's scenario and landing admission with synthetic receipts; it does not assert that a real pregate has run.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-60793-PROOF',
  title: 'PR #60793 fleet refusal scenario and repaired-head landing admission',
  async run(ctx) {
    const refusalScenario = fleetRefusalScenarios[0];
    if (!refusalScenario) return { ok: false, reason: 'Missing FLEET-REFUSAL-NAMES-CAUSE scenario', diff: 'empty scenarios' };
    const refusalOutcome = await refusalScenario.run(ctx);
    if (!refusalOutcome.ok) return refusalOutcome;

    const head = 'a'.repeat(40), oldHead = 'b'.repeat(40);
    const pr: PrInfo = {
      number: 60793,
      head,
      base: 'main',
      state: 'OPEN',
      draft: false,
      title: 'Read first: DIRECTOR',
      author: 'fixture',
      files: ['src/ux-sim/sim-world/supervisors/FLEET-REFUSAL-NAMES-CAUSE.ts'],
    };
    let receiptHead = oldHead;
    let failure: string | null = null;
    const deps: LandDeps = {
      now: () => new Date('2026-12-28T10:55:00Z'),
      stateRoot: ctx.universeRoot,
      mode: 'shadow',
      slots: 1,
      listPrs: async () => [pr],
      prNow: async () => pr,
      receipt: (number, current) => number === pr.number && current === receiptHead ? {
        head: current,
        dir: ctx.universeRoot,
        rawDir: ctx.universeRoot,
        host: 'fixture',
        focused: ['scripts/ratchets/package-import-closure.test.ts'],
        ...(failure ? { red: { failed: [{ name: failure, exit: 1 }] } } : {}),
      } : null,
      olderReceiptHead: (number, current) => number === pr.number && current !== receiptHead ? receiptHead : null,
      focused: () => ({ pass: 1, fail: 0 }),
      security: () => [],
      land: async () => { throw new Error('Unexpected live landing'); },
      post: () => {},
      record: () => {},
    };
    const stale = (await tickLand(deps)).decisions[0];
    receiptHead = head;
    failure = 'rules-and-ratchets';
    const red = (await tickLand(deps)).decisions[0];
    failure = 'merge-main';
    const conflict = (await tickLand(deps)).decisions[0];
    failure = null;
    const green = (await tickLand(deps)).decisions[0];
    const actual = [stale?.cls, red?.cls, conflict?.cls, green?.action, green?.head];
    ctx.recorder.event('land.repair.60793', { actual });
    return JSON.stringify(actual) === JSON.stringify(['stale-head', 'pregate-red', 'merge-conflict', 'land', head])
      ? { ok: true }
      : { ok: false, reason: 'Landing admission changed', diff: JSON.stringify(actual) };
  },
}];
