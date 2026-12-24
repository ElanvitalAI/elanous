import { spawnSync } from 'node:child_process';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

// This exercises synthetic receipts. It does not attest to a live PR or a real pregate.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-55291-REST-REMAINING',
  title: 'A typecheck failure holds the repaired head until its own green receipt',
  async run(ctx) {
    const test = spawnSync(process.execPath, ['test', 'src/self-dev/draft-residue.test.ts', '-t', 'a landing claim arriving after the harvest comment prevents the close'], {
      encoding: 'utf8', timeout: 60_000, env: { ...process.env, FORCE_COLOR: '0' },
    });
    if (test.status !== 0 || !/1 pass/.test(test.stdout + test.stderr)) {
      return { ok: false, reason: 'deferred-close regression test did not pass', diff: (test.stderr || test.error?.message || 'no test result').slice(-900) };
    }
    const oldHead = 'b'.repeat(40);
    const head = 'a'.repeat(40);
    const pr: PrInfo = { number: 55291, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Deferred close repair', author: 'fixture', files: ['src/self-dev/draft-residue.ts'] };
    let receiptHead = oldHead;
    let red = false;
    const deps: LandDeps = {
      now: () => new Date('2026-12-24T00:00:00Z'), stateRoot: ctx.universeRoot, mode: 'shadow', slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (number, h) => number === 55291 && h === receiptHead ? {
        head: h, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['draft-residue.test.ts'],
        ...(red ? { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } } : {}),
      } : null,
      olderReceiptHead: (number, h) => number === 55291 && h !== receiptHead ? receiptHead : null,
      focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('Unexpected live landing'); }, post: () => {}, record: () => {},
      decideBudgetSec: 180, orderPriority: /\bp0\b/u,
    };
    const stale = (await tickLand(deps)).decisions[0];
    receiptHead = head;
    red = true;
    const failed = (await tickLand(deps)).decisions[0];
    red = false;
    const ready = (await tickLand(deps)).decisions[0];
    ctx.recorder.event('land.repair.55291', { stale: stale?.cls, red: failed?.cls, action: ready?.action, head: ready?.head });
    return stale?.cls === 'stale-head' && failed?.cls === 'pregate-red' && ready?.action === 'land' && ready.head === head
      ? { ok: true } : { ok: false, diff: JSON.stringify({ stale, failed, ready }) };
  },
}];
