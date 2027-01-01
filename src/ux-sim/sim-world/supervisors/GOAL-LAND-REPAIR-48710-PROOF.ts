// Simulated landing decisions do not establish a live review or pregate receipt.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as cpuScenes } from './GOAL-HAND-TUI-CPU-SPIN-MSB1-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48710-PROOF',
  title: 'Idle hand CPU and main host health survive the merge; landing requires current green evidence',
  async run(ctx) {
    const cpu = await cpuScenes[0]!.run(ctx);
    if (!cpu.ok) return cpu;
    const repo = resolve(import.meta.dir, '../../../..');
    for (const [file, name] of [
      ['src/instance/state-dir-provenance-ratchet.test.ts', 'ELANOUS_STATE_DIR 을 쓰는 파일은 ELANOUS_STATE_DIR_SOURCE 도 쓴다'],
      ['src/guardian-agent/host-facts.test.ts', 'a row in a maintenance window stays reserved even while its probe is healthy'],
    ]) {
      const result = spawnSync(process.execPath, ['test', file!, '-t', name!], { cwd: repo, encoding: 'utf8', timeout: 90_000 });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      if (result.status !== 0 || !output.includes('1 pass') || !output.includes('0 fail')) {
        return { ok: false, reason: 'Focused merge behavior failed', diff: `${file}: ${result.error?.message ?? output.slice(-2000)}` };
      }
    }
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 48710, head: 'b'.repeat(40), receiptHead: undefined,
        files: ['src/guardian-agent/hosts.ts', 'src/kit/resource-facts/host-probe.ts'] });
      await world.tick();
      const missing = world.lastClass(pr.number);
      if (missing !== 'no-receipt' || world.merges.size) return { ok: false, reason: 'Missing receipt admitted', diff: String(missing) };
      pr.receiptHead = 'a'.repeat(40);
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size) return { ok: false, reason: 'Stale receipt admitted', diff: String(stale) };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size) return { ok: false, reason: 'Red focused test admitted', diff: String(red) };
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size) return { ok: false, reason: 'Conflicting merge admitted', diff: String(conflict) };
      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, reason: 'Old receipt admitted for repaired head', diff: String(world.lastClass(pr.number)) };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.48710', { missing, stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0 ? { ok: true }
        : { ok: false, reason: 'Same-head green receipt did not land exactly once', diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
