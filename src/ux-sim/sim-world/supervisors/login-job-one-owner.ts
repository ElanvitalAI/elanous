// Exercise the desktop visit through its real login-session door with a synthetic launchd.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDailyDesktopVisit } from '../../../../scripts/release-loop/desktop-daily.js';
import type { LaunchctlResult } from '../../../../scripts/release-loop/login-session.js';
import type { SimWorldScenario } from '../types.js';

const ok = (stdout = ''): LaunchctlResult => ({ status: 0, stdout, stderr: '' });
const absent: LaunchctlResult = { status: 113, stdout: '', stderr: 'Could not find service' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOGIN-JOB-ONE-OWNER',
  title: 'Concurrent login jobs keep the winner receipt',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'login-owner');
    mkdirSync(dir, { recursive: true });
    const script = join(dir, 'job.ts'), receipt = join(dir, 'desktop-build.receipt.json');
    const count = join(dir, 'executions');
    writeFileSync(script, `import { appendFileSync, writeFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(count)}, 'run\\n');\nwriteFileSync(${JSON.stringify(receipt)}, '{"outcome":"ok"}', { flag: 'wx' });\n`);
    let loaded = false, attempts = 0, starts = 0, bootouts = 0;
    let command: string[] = [];
    const launchctl = (args: string[]): LaunchctlResult => {
      if (args[0] === 'managername') return ok('System\n');
      if (args[0] === 'print' && /^gui\/\d+$/.test(args[1]!)) return ok('domain');
      if (args[0] === 'print') {
        // Both preflight reads observe absence; after the losing bootstrap, the real child finishes.
        if (attempts === 1 && starts === 1 && !existsSync(receipt)) return absent;
        if (!loaded) return absent;
        if (attempts === 2 && !existsSync(receipt)) {
          const child = spawnSync(command[0]!, command.slice(1), { encoding: 'utf8' });
          assert.equal(child.status, 0, `winner child failed: ${child.stderr}`);
        }
        return ok('pid = 42\n');
      }
      if (args[0] === 'bootstrap') {
        attempts++;
        if (loaded) return { status: 36, stdout: '', stderr: 'Service already exists' };
        const plist = readFileSync(args[2]!, 'utf8');
        assert.match(plist, /<key>RunAtLoad<\/key><false\/>/);
        const array = plist.match(/<key>ProgramArguments<\/key><array>(.*?)<\/array>/s)?.[1];
        assert.ok(array);
        command = [...array.matchAll(/<string>(.*?)<\/string>/gs)].map(m => m[1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
        loaded = true;
        return ok();
      }
      if (args[0] === 'kickstart') { starts++; return ok(); }
      if (args[0] === 'bootout') { bootouts++; loaded = false; return ok(); }
      throw new Error(`unexpected launchctl ${args[0]}`);
    };
    const session = { platform: 'darwin' as const, launchctl, env: { NODE_ENV: 'test' as const, PATH: process.env.PATH }, pollMs: 5, write: () => {} };
    const args = ['desktop-build', '0.0.1', dir, join(dir, 'cut')];
    const visit = () => runDailyDesktopVisit(script, args, receipt, session, { logError: () => {} });
    const winner = visit();
    const loser = visit();
    assert.equal(await loser, 1, 'the concurrent loser must be refused');
    assert.equal(existsSync(receipt), false, 'the loser must not create a failure receipt');
    assert.equal(await winner, 0, 'the winner completes');
    assert.equal(readFileSync(count, 'utf8'), 'run\n', 'exactly one job executed');
    assert.deepEqual(JSON.parse(readFileSync(receipt, 'utf8')), { outcome: 'ok' }, 'the winner success receipt remains');
    assert.deepEqual({ attempts, starts, bootouts }, { attempts: 2, starts: 1, bootouts: 1 });
    ctx.recorder.event('login-job.owner', { attempts, starts, bootouts });
    return { ok: true };
  },
}];
