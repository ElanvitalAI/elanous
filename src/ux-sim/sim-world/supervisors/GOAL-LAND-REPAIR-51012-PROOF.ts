// The landing receipts below are simulated; the actual proposal still needs its own live pregate.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 51012;
const OLD_HEAD = '097dd14e43c4cab0000000000000000000000000';
const REPAIRED_HEAD = '4832f41ee6c1e9e7904ad7ac4575f66c5dd80ac0';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51012-PROOF',
  title: 'MCP builtin CLI native count and isolated MsgInbox store survive main merge; landing requires a same-head green receipt',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const result = spawnSync(process.execPath, ['test', 'src/mcp/server.test.ts'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 120_000,
    });
    const output = result.stdout + result.stderr;
    if (result.status !== 0 || !output.includes('11 pass') || !output.includes('0 fail')) {
      return simWorldFailure('The MCP server focused test did not pass', output.slice(-4000));
    }

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: PR,
        head: REPAIRED_HEAD,
        receiptHead: OLD_HEAD,
        files: ['src/mcp/server.ts', 'src/mcp/server.test.ts'],
      });
      await world.tick();
      if (world.lastClass(PR) !== 'stale-head' || world.merges.size) {
        return simWorldFailure(JSON.stringify(world.ledger()), 'old receipt must not admit the repaired head');
      }
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      if (world.lastClass(PR) !== 'baseline-failing-focused' || world.merges.size) {
        return simWorldFailure(JSON.stringify(world.ledger()), 'red focused result must block landing');
      }
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      if (world.lastClass(PR) !== 'merge-conflict' || world.merges.size) {
        return simWorldFailure(JSON.stringify(world.ledger()), 'main conflict must block landing');
      }
      delete world.hooks.landResult;
      // A conflict is pinned to its head; simulate a replacement before supplying its receipt.
      pr.head = 'b'.repeat(40);
      await world.tick();
      if (world.lastClass(PR) !== 'stale-head' || world.merges.size) {
        return simWorldFailure(JSON.stringify(world.ledger()), 'replacement head must not reuse the previous receipt');
      }
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      if (world.merges.get(PR) !== 1 || world.violations.length) {
        return simWorldFailure(JSON.stringify(world.ledger()), 'same-head green must land once');
      }
      ctx.recorder.event('land.repair.51012', {
        pr: PR,
        mcpServerTests: 11,
        stale: 'stale-head',
        red: 'baseline-failing-focused',
        conflict: 'merge-conflict',
        merges: 1,
      });
      return { ok: true };
    } finally {
      world.dispose();
    }
  },
}];
