import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { desktopReleasePolicy, runDesktopBuild } from '../../../../scripts/release-loop/desktop-build-node.js';
import { runDailyDesktopCli } from '../../../../scripts/release-loop/desktop-daily.js';
import { buildFailureDetail } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'win-build-link-preflight',
  title: 'A symbolic link in the release source stops the build at its first step and is named, before any install, build or paid Windows VM',
  async run(ctx) {
    const policy = desktopReleasePolicy();
    const sourceCommit = 'a'.repeat(40);
    const attempt = async (name: string, listing: string) => {
      const out = join(ctx.universeRoot, name);
      const distDir = join(out, policy.cli_dir);
      mkdirSync(distDir, { recursive: true });
      writeFileSync(join(distDir, policy.cli_package), 'fixture');
      writeFileSync(join(out, policy.release_manifest), JSON.stringify({
        version: '0.4.24', tag: 'v0.4.24', sourceCommit, distDir, publicRepo: 'fixture/release',
      }));
      const steps: string[] = [];
      let cause = '';
      const cut = join(out, 'cut.sha');
      writeFileSync(cut, sourceCommit);
      writeFileSync(join(out, 'verify.rc'), '0');
      // The daily rail builds the graph visit itself, as it does on the build host.
      await runDailyDesktopCli(['desktop-build', '0.4.24', out, cut], join(out, 'desktop-build.receipt.json'), { env: { NODE_ENV: 'test' }, logError: () => {}, build: context => runDesktopBuild(context, (program, args) => {
        steps.push(`${program} ${args[0]}`);
        if (program === 'git') {
          if (args[0] === 'clone') mkdirSync(args.at(-1)!);
          return { status: 0, stdout: args[0] === 'ls-tree' ? listing : '', stderr: '' };
        }
        return { status: 1, stdout: '', stderr: 'install reached' };
      }).catch((error: Error) => { cause = error.message; throw error; }) });
      return { steps, cause };
    };
    const file = '100644 blob 1\tgraphs/policies/ok.yaml';
    const ios = '120000 blob 2\tapps/ios/ElanousiOSKitTests/Sources/x.swift'; // never reaches the Windows build
    const link = '120000 blob 3\tgraphs/policies/heal-loop.yaml';
    const refused = await attempt('linked', [file, ios, link].join('\n'));
    assert.deepEqual(refused.steps, ['git clone', 'git ls-tree']);
    assert.match(refused.cause, /1 symbolic link.*graphs\/policies\/heal-loop\.yaml/);
    assert.ok(!refused.cause.includes('apps/ios'));
    const clean = await attempt('clean', [file, ios].join('\n'));
    assert.match(clean.cause, /install reached/);

    // The rehearsal's receipt kept only stack frames; the named error must survive.
    const eperm = "EPERM: operation not permitted, symlink 'C:\\src\\policies.yaml'";
    const detail = buildFailureDetail(`${eperm}\n${'      at buildDesktopMain (build-main.ts:149:3)\n'.repeat(20)}error: script "build:main" exited with code 1`);
    assert.ok(detail.startsWith(eperm) && detail.endsWith('exited with code 1'));
    ctx.recorder.event('win-build-link-preflight', { refused: refused.cause, steps: refused.steps });
    return { ok: true };
  },
}];
