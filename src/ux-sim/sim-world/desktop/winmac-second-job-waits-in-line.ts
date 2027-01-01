// A batch of guest jobs enters the scheduler used by office fan-out. The devices alone are fake.
import assert from 'node:assert/strict';
import { runSideBySide } from '../../../rtcu/multi-os/side-by-side.js';
import type { SimWorldScenario } from '../types.js';
import { prlVmLock } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-SECOND-JOB-WAITS-IN-LINE',
  title: 'Same guest waits while another guest runs',
  async run(ctx) {
    const starts: string[] = [], ends: string[] = [];
    let release!: () => void;
    const both = new Promise<void>(resolve => { release = resolve; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        runSideBySide([
          { guest: 'windows', label: 'first' },
          { guest: 'mac', label: 'mac' },
          { guest: 'windows', label: 'second' },
        ], {
          fits: () => 3,
          wake: async () => true,
          sleep: async () => true,
          stopped: () => false,
          work: async job => {
            starts.push(job.label);
            if (starts.includes('first') && starts.includes('mac')) release();
            await both;
            if (job.label === 'second') assert(ends.includes('first'), 'second Windows job started before first ended');
            ends.push(job.label);
            return { status: 'done', why: 'finished', file: null };
          },
        }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('independent guests did not overlap')), 2000); }),
      ]);
      assert.deepEqual(starts, ['first', 'mac', 'second']);
      assert.deepEqual(result.results.map(row => row.status), ['done', 'done', 'done']);
      assert.equal(result.peak, 2);
      const started: string[] = [];
      const unsafe = await runSideBySide([
        { guest: 'windows', label: 'front' }, { guest: 'windows', label: 'waiting' }, { guest: 'mac', label: 'other' },
      ], {
        fits: () => 3, stopped: () => false, wake: async () => true,
        sleep: async guest => guest !== 'windows',
        work: async job => { started.push(job.label); return { status: 'done', why: 'finished', file: null }; },
      });
      assert.deepEqual(started, ['front', 'other']);
      assert.deepEqual(unsafe.results.map(row => [row.status, row.why]), [
        ['needs-human', 'finished; Could not suspend guest'],
        ['needs-human', 'Previous guest could not be suspended'],
        ['done', 'finished'],
      ]);
      let stopped = false;
      const stopWakes: string[] = [], stopWork: string[] = [], stopSleeps: string[] = [];
      let firstRunning!: () => void;
      const firstStarted = new Promise<void>(resolve => { firstRunning = resolve; });
      const stopping = runSideBySide([
        { guest: 'windows', label: 'front' }, { guest: 'windows', label: 'waiting' },
      ], {
        fits: () => 2, stopped: () => stopped,
        wake: async guest => { stopWakes.push(guest); return true; },
        sleep: async guest => { stopSleeps.push(guest); return true; },
        work: async (job, signal) => {
          stopWork.push(job.label);
          firstRunning();
          await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
          return { status: 'failed', why: 'aborted', file: null };
        },
      });
      await firstStarted;
      stopped = true;
      const stoppedResult = await Promise.race([
        stopping,
        new Promise<never>((_, reject) => { setTimeout(() => reject(Error('stopped guest did not release')), 2000).unref(); }),
      ]);
      assert.deepEqual(stopWakes, ['windows']);
      assert.deepEqual(stopWork, ['front']);
      assert.deepEqual(stopSleeps, ['windows']);
      assert.deepEqual(stoppedResult.results.map(row => [row.status, row.why]), [
        ['stopped', 'Stopped'], ['stopped', 'Stopped before starting'],
      ]);
      // Real carrier-side lock, with a local shell and synthetic VM identity. A child owns the lock and exits without releasing it.
      const home = join(ctx.universeRoot, 'carrier-lock');
      mkdirSync(home, { recursive: true });
      const vmId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
      const lockModule = join(import.meta.dir, '../../../land-graph/win-scenario-prlctl-transport.ts');
      const childCode = `import { prlVmLock } from ${JSON.stringify(lockModule)}; import { spawnSync } from 'node:child_process';
        const sh=cmd=>{const r=spawnSync('sh',['-c',cmd],{encoding:'utf8',env:process.env});return {status:r.status,stdout:r.stdout}};
        const r=prlVmLock({vm:'windows'},{run:()=>({status:0,stdout:'ID: {${vmId}}'}),sh,dir:'locks',ttlSec:3600});
        console.log('reason' in r ? r.reason : 'got');`;
      const child = () => Bun.spawn({ cmd: [process.execPath, '-e', childCode], env: { ...process.env, HOME: home }, stdout: 'pipe', stderr: 'pipe' });
      const contenders = [child(), child()];
      const words = await Promise.all(contenders.map(async process => {
        const text = await new Response(process.stdout).text();
        assert.equal(await process.exited, 0);
        return text.trim();
      }));
      assert.deepEqual(words.sort(), ['got', 'vm-busy']);
      const sh = (cmd: string) => {
        const r = spawnSync('sh', ['-c', cmd], { encoding: 'utf8', env: { ...process.env, HOME: home } });
        return { status: r.status, stdout: r.stdout };
      };
      const options = { run: () => ({ status: 0, stdout: `ID: {${vmId}}` }), sh, dir: 'locks', ttlSec: 3600 };
      const owner = readFileSync(join(home, 'locks', vmId, 'owner'), 'utf8');
      assert.deepEqual(prlVmLock({ vm: 'windows' }, options), { reason: 'vm-busy' });
      assert.equal(readFileSync(join(home, 'locks', vmId, 'owner'), 'utf8'), owner);
      ctx.recorder.event('desktop.waiting-line', { starts, ends, peak: result.peak, stopWork, lock: words });
      return { ok: true };
    } finally { if (timer) clearTimeout(timer); release(); }
  },
}];
