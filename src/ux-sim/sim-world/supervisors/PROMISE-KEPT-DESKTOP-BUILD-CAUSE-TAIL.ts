import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { desktopReleasePolicy, runDesktopBuild } from '../../../../scripts/release-loop/desktop-build-node.js';
import { runDailyDesktopCli } from '../../../../scripts/release-loop/desktop-daily.js';
import { simWorldScenarios as oldScenarios } from './DESKTOP-BUILD-CAUSE-TAIL.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-DESKTOP-BUILD-CAUSE-TAIL',
  title: 'Daily desktop build preserves masked output and the actual diagnostic',
  async run(ctx) {
    const old = await oldScenarios.find(scene => scene.id === 'DESKTOP-BUILD-CAUSE-TAIL')!.run(ctx);
    if (!old.ok) return old;
    const policy = desktopReleasePolicy();
    const version = '0.4.21', sourceCommit = 'a'.repeat(40);
    const out = join(ctx.universeRoot, 'second-prepared'), distDir = join(out, policy.cli_dir);
    const cut = join(ctx.universeRoot, 'second-cut.sha');
    const logs = join(ctx.universeRoot, 'logs'), receipt = join(logs, 'desktop-build.receipt.json');
    mkdirSync(distDir, { recursive: true });
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(distDir, policy.cli_package), 'fixture');
    writeFileSync(join(out, policy.release_manifest), JSON.stringify({ version, tag: `v${version}`, sourceCommit, distDir, publicRepo: 'fixture/release' }));
    writeFileSync(cut, sourceCommit);
    writeFileSync(join(logs, 'verify.rc'), '0');
    const stderr = '$ bun run build:main --flag\n'.repeat(100) + 'token=fixture-only\n';
    const stdout = 'electron-builder starting\nnotarization Invalid: errSec fixture diagnostic\n' + 'ordinary output\n'.repeat(200);
    const exit = await runDailyDesktopCli(['desktop-build', version, out, cut], receipt, {
      env: { NODE_ENV: 'test' }, logError: () => {},
      build: context => runDesktopBuild(context, (program, args) => {
        if (program === 'git') {
          if (args[0] === 'clone') mkdirSync(args.at(-1)!);
          return { status: 0, stdout: '', stderr: '' };
        }
        assert.equal(program, 'env');
        assert.ok(args.includes('install'));
        return { status: 1, stdout, stderr };
      }),
    });
    const result = JSON.parse(readFileSync(receipt, 'utf8'));
    assert.equal(exit, 1);
    assert.equal(result.outcome, 'fail');
    assert.ok(result.cause.includes('notarization Invalid: errSec fixture diagnostic'), `Expected stdout notarization diagnostic in cause; observed: ${result.cause}`);
    assert.ok(!result.cause.includes('fixture-only'));
    const full = readFileSync(join(logs, 'desktop-build.full.log'), 'utf8');
    assert.ok(full.includes(stdout), 'Expected complete stdout in full log');
    assert.ok(full.includes(stderr.replace('fixture-only', '[REDACTED]')), 'Expected complete masked stderr in full log');
    assert.ok(!full.includes('fixture-only'));
    ctx.recorder.event('desktop-build.full-log', { cause: result.cause });

    // A build that fails after the signing secrets were read: made-up values, and none of them may reach the log.
    const values = {
      [policy.mac_sign.identity_secret]: `${policy.mac_sign.identity_prefix} Made Up (FIXTURE001)`,
      [policy.mac_sign.keychain_secret]: join(ctx.universeRoot, 'made-up-release.keychain-db'),
      [policy.mac_sign.notary_profile_secret]: 'made-up-notary-profile',
      [policy.mac_sign.keychain_password_secret]: 'made up pass phrase 7Q',
    };
    let secretReads = 0;
    const signedExit = await runDailyDesktopCli(['desktop-build', version, out, cut], receipt, {
      env: { NODE_ENV: 'test' }, logError: () => {},
      build: context => runDesktopBuild(context, (program, args) => {
        const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
        if (program === 'git') {
          if (args[0] === 'clone') mkdirSync(args.at(-1)!);
          return ok();
        }
        if (args[0] === 'secret') {
          secretReads += 1;
          return ok(Object.entries(values).map(([name, value]) => `export ${name}='${value}'`).join('\n'));
        }
        if (program === 'security') return ok(`  1) ABCDEF "${values[policy.mac_sign.identity_secret]}"\n     1 valid identities found`);
        if (program === 'codesign') return ok();
        assert.equal(program, 'env');
        if (args.includes('install')) return ok('install finished\n');
        assert.ok(args.includes('dist:mac'));
        return { status: 1, stdout: `packing the app\nprofile ${values[policy.mac_sign.notary_profile_secret]}\n`, stderr: 'error: notarization refused\n' };
      }, { runInput: () => ({ status: 0, stdout: '', stderr: '' }) }),
    });
    const signedLog = readFileSync(join(logs, 'desktop-build.full.log'), 'utf8');
    assert.equal(signedExit, 1);
    assert.equal(secretReads, 1, 'the scene must pass the read of the signing secrets');
    for (const line of ['install finished', 'packing the app', 'error: notarization refused']) assert.ok(signedLog.includes(line), `Expected «${line}» in the full log`);
    for (const [name, value] of Object.entries(values)) assert.ok(!signedLog.includes(value), `The value of ${name} is in the full log`);
    assert.ok(!signedLog.includes('export '), 'The answer of the secret read is in the full log');
    ctx.recorder.event('desktop-build.full-log-without-secrets', { secretReads, leaked: 0 });
    return { ok: true };
  },
}];
