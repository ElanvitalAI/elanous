// Receipts below are simulated; they do not establish a live pregate result.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../../../../scripts/public-export.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51838-PROOF',
  title: 'Public export preserves private boundaries and reports omitted checks before same-head landing',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'export-source');
    const out = join(ctx.universeRoot, 'export-output');
    const files: Record<string, string> = {
      'release/public-export.yaml': 'include: [src/**, apps/pwa/**]\nexclude: []\nkeepOnly:\n  src/members: [public.ts]\nreplace: {}\n',
      'src/members/public.ts': 'export const visible = 1;\n',
      'src/members/private.ts': 'export const hidden = 1;\n',
      'src/ux-sim/sim-world/demo/check.ts': "import '../../../members/private';\nexport const check = 1;\n",
      'apps/pwa/src/test-devices/device.ts': "import '../../../../src/ux-sim/sim-world/demo/check';\nexport const device = 1;\n",
    };
    for (const [file, body] of Object.entries(files)) {
      mkdirSync(join(root, file, '..'), { recursive: true });
      writeFileSync(join(root, file), body);
    }
    for (const args of [['init', '-q'], ['add', '-A']]) {
      const git = spawnSync('git', args, { cwd: root });
      if (git.status !== 0) return simWorldFailure(String(git.stderr), 'Fixture git setup failed');
    }
    const log: string[] = [];
    const oldError = console.error;
    let rc: number;
    try {
      console.error = (...args: unknown[]) => { log.push(args.map(String).join(' ')); };
      rc = run(['--out', out, '--no-private-list'], root, []);
    } finally { console.error = oldError; }
    const report = log.join('\n');
    if (rc !== 0 || !existsSync(join(out, 'src/members/public.ts')) || existsSync(join(out, 'src/members/private.ts'))
      || existsSync(join(out, 'src/ux-sim/sim-world/demo/check.ts')) || existsSync(join(out, 'apps/pwa/src/test-devices/device.ts'))
      || !report.includes('excluded by private import: 2 files')
      || !report.includes('src/ux-sim/sim-world/demo/check.ts ← src/members/private.ts')
      || !report.includes('apps/pwa/src/test-devices/device.ts ← src/ux-sim/sim-world/demo/check.ts')) {
      return simWorldFailure(JSON.stringify({ rc, report }), 'Public export must retain the private boundary and name both omitted checks');
    }

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 51838, head: 'b'.repeat(40), receiptHead: 'a'.repeat(40), files: ['scripts/public-export.ts'] });
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0) return simWorldFailure(JSON.stringify(world.ledger()), 'Old-head receipt must not land');
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      if (world.lastClass(pr.number) !== 'baseline-failing-focused' || world.merges.size !== 0) return simWorldFailure(JSON.stringify(world.ledger()), 'Red focused checks must not land');
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      if (world.lastClass(pr.number) !== 'merge-conflict' || world.merges.size !== 0) return simWorldFailure(JSON.stringify(world.ledger()), 'Merge conflicts must not land');
      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0) return simWorldFailure(JSON.stringify(world.ledger()), 'Repaired head must require its own receipt');
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.51838', { merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0 ? { ok: true } : simWorldFailure(JSON.stringify(world.ledger()), 'Same-head green must land exactly once');
    } finally { world.dispose(); }
  },
}];
