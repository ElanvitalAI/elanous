// The landing receipts below are simulated; the actual proposal still needs its own live pregate.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 50819;
const OLD_HEAD = '45f02ebae900fe02b128f3bd553e91128b887357';
const REPAIRED_HEAD = '66c1d469aadfbed0e008381f8a38c9bbf44ce5f5';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-50819-PROOF',
  title: 'Fresh-host launch and review placement survive the repair; landing requires a same-head green receipt',
  async run(ctx) {
    const hostDir = join(ctx.universeRoot, 'fresh-host');
    mkdirSync(hostDir, { recursive: true });
    const home = realpathSync(hostDir);
    const work = join(home, 'elanous-hq', 'hands', 'HAND-A', 'work');
    const probe = join(home, 'child-probe.mjs');
    writeFileSync(probe, 'console.log(JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));');
    const child = spawnElanousSync(['--version'], { executable: 'eln', bin: probe, stateDir: join(home, 'state'), cwd: work,
      env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin', ELANOUS_TRACK: 'HAND-A' }, encoding: 'utf8' });
    let launched: { cwd?: string; args?: string[] };
    try { launched = JSON.parse(String(child.stdout)); } catch { return simWorldFailure(String(child.stderr), 'fresh-host child did not return a valid response'); }
    if (child.status !== 0 || launched.cwd !== work || JSON.stringify(launched.args) !== JSON.stringify(['--config-dir', join(home, 'state'), '--version'])
      || !existsSync(join(home, 'elanous-hq', 'hands', 'HAND-A', 'tmp')) || !existsSync(join(home, 'elanous-hq', 'hands', 'HAND-A', 'logs'))) {
      return simWorldFailure(JSON.stringify({ status: child.status, launched }), 'fresh-host launch lost its workspace or isolated arguments');
    }

    const now = Date.parse('2026-12-17T08:30:00Z');
    const place = gatePlacement(now, { event: () => {} }, join(ctx.universeRoot, 'placement'), { slots: null, facts: [{
      host: 'h1', roles: ['review', 'hand'], paid: false, paidApproved: true, hq: false, health: 'healthy',
      priority: 0, ncpu: 10, load1: 1, loadAt: new Date(now).toISOString(), memAvailGb: 256, diskFreeMb: 65536,
      note: null, source: 'ledger',
    }] });
    const hosts = place({ purpose: 'review', action: 'review', kind: 'review-body', candidates: [{ host: 'h1' }] });
    if (hosts.length !== 1 || hosts[0] !== 'h1') return simWorldFailure(JSON.stringify(hosts), 'measured review host was not placed');

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: PR, head: REPAIRED_HEAD, receiptHead: OLD_HEAD,
        files: ['src/kit/hand-workspace/hand-workspace.test.ts', 'src/kit/review-mix/no-hardcoded-reviewers-b2.test.ts'] });
      await world.tick();
      if (world.lastClass(PR) !== 'stale-head' || world.merges.size) return simWorldFailure(JSON.stringify(world.ledger()), 'old receipt must not admit the repaired head');
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      if (world.lastClass(PR) !== 'baseline-failing-focused' || world.merges.size) return simWorldFailure(JSON.stringify(world.ledger()), 'red focused result must block landing');
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      if (world.lastClass(PR) !== 'merge-conflict' || world.merges.size) return simWorldFailure(JSON.stringify(world.ledger()), 'main conflict must block landing');
      delete world.hooks.landResult;
      // A conflict is pinned to its head; simulate a replacement before supplying its receipt.
      pr.head = 'b'.repeat(40);
      await world.tick();
      if (world.lastClass(PR) !== 'stale-head' || world.merges.size) return simWorldFailure(JSON.stringify(world.ledger()), 'replacement head must not reuse the previous receipt');
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      if (world.merges.get(PR) !== 1 || world.violations.length) return simWorldFailure(JSON.stringify(world.ledger()), 'same-head green must land once');
      ctx.recorder.event('land.repair.50819', { pr: PR, freshHost: true, hosts, stale: 'stale-head', red: 'baseline-failing-focused', conflict: 'merge-conflict', merges: 1 });
      return { ok: true };
    } finally { world.dispose(); }
  },
}];
