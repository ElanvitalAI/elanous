import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testFile = 'src/maturity/cli-maturity.test.ts';
const testName = 'real isolated CLI help switches roles, help-all, and direct hidden-command help';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51202-PROOF',
  title: 'CLI maturity survives the repair and landing requires same-head green evidence',
  async run(ctx) {
    const source = readFileSync(resolve(repo, testFile), 'utf8');
    const start = source.indexOf(`test('${testName}'`);
    const end = source.indexOf("test('config helpRole", start);
    if (start < 0 || end < 0 || !source.slice(start, end).includes('}, 60000);')) {
      return { ok: false, reason: 'CLI maturity timeout repair is missing', diff: 'Expected the real CLI test to have a 60000 ms timeout' };
    }
    const child = spawn('bun', ['test', testFile, '-t', testName], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += String(chunk); });
    child.stderr.on('data', chunk => { output += String(chunk); });
    const status = await new Promise<number | null>(done => {
      child.once('error', () => done(null));
      child.once('close', done);
    });
    if (status !== 0 || !output.includes('1 pass') || !output.includes('0 fail')) {
      return { ok: false, reason: 'Real isolated CLI maturity test failed', diff: output.slice(-2000) || `exit ${status}` };
    }

    const head = 'b'.repeat(40);
    const oldHead = 'a'.repeat(40);
    const world = new LandWorld(ctx.seed);
    const conflict = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    try {
      const pr = world.add({ number: 51202, head, receiptHead: oldHead, files: [testFile] });
      await world.tick();
      const stale = world.lastClass(51202);
      if (stale !== 'stale-head' || world.merges.size) return { ok: false, reason: 'Stale receipt was accepted', diff: String(stale) };
      pr.receiptHead = head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(51202);
      if (red !== 'baseline-failing-focused' || world.merges.size) return { ok: false, reason: 'Red receipt was accepted', diff: String(red) };
      conflict.add({ number: 51202, head, files: [testFile] });
      await conflict.tick();
      const blocked = conflict.lastClass(51202);
      if (blocked !== 'merge-conflict' || conflict.merges.size) return { ok: false, reason: 'Conflict was accepted', diff: String(blocked) };
      pr.focused = { pass: 1, fail: 0 };
      await world.tick();
      const merges = world.merges.get(51202);
      ctx.recorder.event('land.repair.51202', { cliStatus: status, stale, red, blocked, merges });
      return merges === 1 && !world.violations.length
        ? { ok: true }
        : { ok: false, reason: 'Same-head green receipt did not land once', diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); conflict.dispose(); }
  },
}];
