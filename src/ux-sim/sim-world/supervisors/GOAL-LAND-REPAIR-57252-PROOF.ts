// Simulated landing receipts do not establish a live pregate result.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as releaseScenes } from '../release/install-version-dir-atomic-rest-remaining-rest-e1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57252-PROOF',
  title: 'PR 57252 changed-tsc repair and same-head landing admission',
  async run(ctx) {
    const scene = releaseScenes.find(s => s.id === 'INSTALL-VERSION-DIR-ATOMIC-REST-REMAINING-REST-E1');
    if (!scene) return { ok: false, diff: 'Repaired INSTALL-VERSION-DIR-ATOMIC-REST-REMAINING-REST-E1 scene missing' };
    const universeRoot = join(ctx.universeRoot, 'install-version-dir-atomic-rest-remaining-rest-e1');
    const fakeGhBin = join(ctx.universeRoot, 'fake-gh-bin');
    mkdirSync(universeRoot, { recursive: true });
    mkdirSync(fakeGhBin, { recursive: true });
    writeFileSync(join(fakeGhBin, 'gh'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
    const prevPath = process.env.PATH;
    process.env.PATH = `${fakeGhBin}:${prevPath ?? ''}`;
    let replay;
    try {
      replay = await scene.run({ ...ctx, universeRoot });
    } finally {
      if (prevPath === undefined) delete process.env.PATH;
      else process.env.PATH = prevPath;
    }
    if (!replay.ok) return replay;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({
        number: 57252,
        head: 'b'.repeat(40),
        receiptHead: 'a'.repeat(40),
        files: [
          'src/ux-sim/sim-world/release/install-version-dir-atomic-rest-remaining-rest-e1.ts',
        ],
      });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size !== 0) {
        return { ok: false, diff: `Expected stale-head, got ${stale}` };
      }

      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size !== 0) {
        return { ok: false, diff: `Expected baseline-failing-focused, got ${red}` };
      }

      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size !== 0) {
        return { ok: false, diff: `Expected merge-conflict, got ${conflict}` };
      }

      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0) {
        return { ok: false, diff: 'Old receipt accepted for repaired head' };
      }

      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.57252', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0
        ? { ok: true }
        : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally {
      world.dispose();
    }
  },
}];
