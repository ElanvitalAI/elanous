// External-world fixture for the real daily desktop entry. No credentials or network are used.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { desktopReleasePolicy, runDesktopBuild } from '../../../../scripts/release-loop/desktop-build-node.js';
import { runDailyDesktopCli } from '../../../../scripts/release-loop/desktop-daily.js';
import type { CommandRunner } from '../../../../scripts/release-loop/node-verdict.js';

const [root, receipt, refusal] = process.argv.slice(2);
if (!root || !receipt) throw new Error('fixture requires root and receipt');
const policy = desktopReleasePolicy();
const events = join(root, 'commands.log');
const exports = [[policy.mac_sign.identity_secret, 'Developer ID Application: Fixture'],
  [policy.mac_sign.keychain_secret, '/tmp/fixture-release.keychain-db'],
  [policy.mac_sign.notary_profile_secret, 'fixture'], [policy.mac_sign.keychain_password_secret, 'fixture-password']]
  .map(([name, value]) => `export ${name}='${value}'`).join('\n');
const run: CommandRunner = (program, args, cwd) => {
  if (program === 'git' && args[0] === 'clone') mkdirSync(args.at(-1)!, { recursive: true });
  if (program === 'eln') return { status: 0, stdout: exports, stderr: '' };
  if (program === 'security' && args[0] === 'find-identity') return { status: 0, stdout: '1) DEADBEEF "Developer ID Application: Fixture"', stderr: '' };
  if (program === 'env' && args.includes('dist:mac')) {
    // Electron builder and its signing/notary hooks are the external boundary.
    // Run two throwaway executables; the real entry checks their combined exit.
    for (const command of ['sign', 'notarize']) {
      const result = spawnSync(join(root, command), [], { env: { ...process.env, FIXTURE_EVENTS: events, FIXTURE_REFUSE: refusal ?? '' } });
      if (result.status !== 0) return { status: result.status, stdout: '', stderr: `${command} refused` };
    }
    const output = join(cwd!, policy.builder_output);
    mkdirSync(join(output, 'mac', policy.mac_sign.app_bundle), { recursive: true });
    for (const name of ['fixture.dmg', 'fixture.exe', 'fixture.zip', 'fixture.zip.blockmap']) writeFileSync(join(output, name), 'fixture');
  }
  if (program === 'spctl') return { status: 0, stdout: 'source=Notarized Developer ID', stderr: '' };
  return { status: 0, stdout: '', stderr: '' };
};
const build: typeof runDesktopBuild = context => runDesktopBuild(context, run, { runInput: () => ({ status: 0 }), drHistoryDir: join(root, 'history') });
const exit = await runDailyDesktopCli(['desktop-build', '0.4.28', join(root, 'prep'), join(root, 'cut.sha')], receipt,
  { build, logError: line => appendFileSync(join(root, 'desktop-error.log'), line + '\n') });
process.exitCode = exit;
