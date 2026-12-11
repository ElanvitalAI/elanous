import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handDiskRow, diskHoldStep, loadHandWtAgePolicy, runHandWtAge, type HandWtAgeDeps } from '../../../kit/reap/hand-wt-age.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-DISK-FLEET-WORK-REAP',
  title: 'Pressure releases minih after safely reaping completed fleet batches',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home');
    const root = join(home, 'hands');
    const fleet = join(home, 'fleet-work');
    const done = join(fleet, 'fc-complete');
    const active = join(fleet, 'fc-running');
    const at = new Date('2026-11-01T12:00:00Z');
    const old = new Date(at.getTime() - 48 * 60 * 60_000);
    mkdirSync(root, { recursive: true });
    mkdirSync(join(done, 'source'), { recursive: true });
    mkdirSync(join(active, 'source'), { recursive: true });
    for (const dir of [done, active]) {
      writeFileSync(join(dir, 'source', 'work.txt'), 'capsule');
      writeFileSync(join(dir, 'goals.json'), '{"goal":"preserved"}');
    }
    writeFileSync(join(done, 'batch.rc'), '0\n');
    for (const path of [join(done, 'source', 'work.txt'), join(done, 'source'), join(done, 'goals.json'), join(done, 'batch.rc'), done]) utimesSync(path, old, old);
    const p = loadHandWtAgePolicy();
    let free = 705;
    const removed: string[] = [];
    const deps: HandWtAgeDeps = {
      now: () => at,
      freeMb: () => free,
      busyPaths: () => [],
      git: () => ({ status: 0, stdout: '' }),
      removeDir: (path) => { removed.push(path); rmSync(path, { recursive: true, force: true }); free = p.hold.releaseFreeMbAtLeast + 1_000; return true; },
    };
    const receipt = runHandWtAge({ root, homeDir: home, apply: true, policy: p }, deps);
    const prior = diskHoldStep(null, 705, true, p, at.toISOString()).hold;
    const row = handDiskRow('minih', { schema: 'hand-wt-age-answer/1', root, freeMbNow: receipt.freeMbAfter, last: receipt, running: false, started: true }, prior, p, at.toISOString());
    const saved = join(root, '_salvage', '20261101');
    ctx.recorder.event('fleet-reap', { removed, freeMb: receipt.freeMbAfter, status: row.status });
    if (receipt.mode !== 'pressure' || removed.length !== 1 || removed[0] !== done
      || existsSync(join(done, 'source')) || readFileSync(join(saved, 'fleet__fc-complete.goals.json'), 'utf8') !== '{"goal":"preserved"}'
      || readFileSync(join(saved, 'fleet__fc-complete.batch.rc'), 'utf8') !== '0\n'
      || !existsSync(join(active, 'source', 'work.txt')) || (receipt.freeMbAfter ?? 0) < 20_480
      || row.status !== 'released' || row.hold !== null) {
      return { ok: false, diff: `Completed fleet batch was not safely reclaimed: ${JSON.stringify({ receipt, removed, row })}` };
    }
    return { ok: true };
  },
}];
