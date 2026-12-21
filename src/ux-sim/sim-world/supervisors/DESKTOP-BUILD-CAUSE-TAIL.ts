import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { desktopReleasePolicy, runDesktopBuild } from '../../../../scripts/release-loop/desktop-build-node.js';
import { runDailyDesktopCli } from '../../../../scripts/release-loop/desktop-daily.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BUILD-CAUSE-TAIL',
  title: 'Desktop build receipts retain stderr errors after long Bun command echoes',
  async run(ctx) {
    const policy = desktopReleasePolicy();
    const version = '0.4.21';
    const sourceCommit = 'a'.repeat(40);
    const out = join(ctx.universeRoot, 'prepared');
    const distDir = join(out, policy.cli_dir);
    const cut = join(ctx.universeRoot, 'cut.sha');
    const receipt = join(ctx.universeRoot, 'desktop-build.receipt.json');
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, policy.cli_package), 'fixture');
    writeFileSync(join(out, policy.release_manifest), JSON.stringify({
      version, tag: 'v0.4.21', sourceCommit, distDir, publicRepo: 'fixture/release',
    }));
    writeFileSync(cut, sourceCommit);
    writeFileSync(join(ctx.universeRoot, 'verify.rc'), '0');

    const errors: string[] = [];
    const exit = await runDailyDesktopCli(['desktop-build', version, out, cut], receipt, {
      env: { NODE_ENV: 'test' },
      logError: line => { errors.push(line); },
      build: context => runDesktopBuild(context, (program, args) => {
        if (program === 'git') {
          if (args[0] === 'clone') mkdirSync(args.at(-1)!);
          return { status: 0, stdout: '', stderr: '' };
        }
        assert.equal(program, 'env');
        assert.ok(args.includes('install'));
        return { status: 1, stdout: '', stderr: '$ bun run postinstall\n'.repeat(40)
          + 'token=fixture-only\nerror: ENOSPC writing native module\nerror: postinstall exited with code 1\n' };
      }),
    });
    const { outcome, causeKind, cause } = JSON.parse(readFileSync(receipt, 'utf8'));
    assert.deepEqual([exit, outcome, causeKind], [1, 'fail', 'build-command']);
    if (typeof cause !== 'string' || !cause.includes('error: ENOSPC writing native module')) {
      return simWorldFailure('Expected ENOSPC writing native module in receipt cause, but the diagnostic was missing.');
    }
    assert.match(cause, /token=\[REDACTED\]/);
    assert.ok(!cause.includes('fixture-only') && cause.length <= 500);
    assert.ok(cause.endsWith('error: postinstall exited with code 1'));
    assert.ok(errors[0]?.endsWith('cause=' + cause));
    ctx.recorder.event('desktop-build.receipt', { exit, outcome, causeKind, cause });
    return { ok: true };
  },
}];
