// LOGIN-JOB-PRINT-NO-ANSWER — exercise the real login-session polling loop against a synthetic launchd.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInLoginSession, type LaunchctlResult } from '../../../../scripts/release-loop/login-session.js';
import type { SimWorldScenario } from '../types.js';

const ok = (stdout = ''): LaunchctlResult => ({ status: 0, stdout, stderr: '' });
const absent: LaunchctlResult = { status: 113, stdout: '', stderr: 'Could not find service' };
const unanswered: LaunchctlResult = { status: null, stdout: '', stderr: '' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOGIN-JOB-PRINT-NO-ANSWER',
  title: 'Unanswered launchctl reads do not end a healthy login job',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'launchd');
    mkdirSync(dir, { recursive: true });
    const script = join(dir, 'build.ts');
    const marker = join(dir, 'built');
    writeFileSync(script, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'built');`);

    async function visit(mode: 'healthy' | 'ended') {
      let loaded = false, reads = 0, bootouts = 0;
      let command: string[] = [];
      const launchctl = (args: string[]): LaunchctlResult => {
        if (args[0] === 'managername') return ok('System\n');
        if (args[0] === 'print' && /^gui\/\d+$/.test(args[1]!)) return ok('domain');
        if (args[0] === 'print') {
          if (!loaded) return absent;
          reads++;
          if (reads <= 3) return unanswered;
          if (mode === 'ended') return ok('state = not running\nlast exit code = 9\n');
          const child = spawnSync(command[0]!, command.slice(1), { encoding: 'utf8' });
          assert.equal(child.status, 0, `real child failed: ${child.stderr}`);
          return ok('pid = 42\n');
        }
        if (args[0] === 'bootstrap') {
          const plist = readFileSync(args[2]!, 'utf8');
          const array = plist.match(/<key>ProgramArguments<\/key><array>(.*?)<\/array>/s)?.[1];
          assert.ok(array, 'launchd received program arguments');
          command = [...array.matchAll(/<string>(.*?)<\/string>/gs)].map(m => m[1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
          loaded = true;
          return ok();
        }
        if (args[0] === 'kickstart') return ok();
        if (args[0] === 'bootout') { bootouts++; loaded = false; return ok(); }
        throw new Error(`unexpected launchctl command ${args[0]}`);
      };
      const result = runInLoginSession({ name: `sim-${mode}`, script, args: [], timeoutMs: 10_000 },
        { platform: 'darwin', launchctl, env: { NODE_ENV: 'test', PATH: process.env.PATH }, pollMs: 1, write: () => {} });
      return { result, counts: () => ({ reads, bootouts }) };
    }

    const healthy = await visit('healthy');
    assert.equal(await healthy.result, 0, 'three unanswered reads must not fail a healthy job');
    assert.equal(readFileSync(marker, 'utf8'), 'built', 'the actual child completed after unanswered reads');
    assert.deepEqual(healthy.counts(), { reads: 4, bootouts: 1 }, 'the healthy job was not stopped during unanswered reads');

    const ended = await visit('ended');
    await assert.rejects(ended.result, /ended without an exit code/, 'a confirmed ended job without a receipt must fail');
    assert.deepEqual(ended.counts(), { reads: 6, bootouts: 1 }, 'only three confirmed ended reads trigger failure');
    ctx.recorder.event('login-job.print', { unanswered: 3, healthyReads: 4, endedReads: 6 });
    return { ok: true };
  },
}];
