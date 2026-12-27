// Simulated receipts exercise the land tick; they are not a live pregate receipt.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as versionScenes } from './GOAL-FU-MAIN-18DB1C041690ECEB1285-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54030-PROOF',
  title: 'The version repair survives main and landing requires a current green receipt',
  async run(ctx) {
    const source = readFileSync(resolve(import.meta.dir, '../../../version/cli-reads-its-own-version.test.ts'), 'utf8');
    if (!source.includes("process.platform === 'win32' ? 'junction' : 'dir'") || source.includes('describe.skipIf(process.platform')) {
      return { ok: false, diff: 'Windows directory-link behavior is missing or skipped' };
    }
    const version = versionScenes.find(scene => scene.id === 'GOAL-FU-MAIN-18DB1C041690ECEB1285-PROOF');
    if (!version) return { ok: false, diff: 'Version recovery proof is missing' };
    const result = await version.run(ctx);
    if (!result.ok) return result;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 54030, head: 'b'.repeat(40), receiptHead: 'a'.repeat(40),
        files: ['src/version/cli-reads-its-own-version.test.ts'] });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size) return { ok: false, diff: `stale: ${stale}` };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: `red: ${red}` };
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size) return { ok: false, diff: `conflict: ${conflict}` };
      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'Old receipt accepted for repaired head' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.54030', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0 ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
