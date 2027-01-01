import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { firstRunEnvironment } from './nexus-first-run.js';
import { parseInstalledVersionLine } from '../../src/version/installed-version-line.js';
import type { Runner } from '../../src/cli/release-cli.js';

const runCommand: Runner = (command, args, cwd, opts) => {
  const result = spawnSync(command, [...args], { maxBuffer: 16 * 1024 * 1024, cwd, env: opts?.env, input: opts?.input, encoding: 'utf8', timeout: 180_000 });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
};

/** Verify what the published installer actually installs, independently of the notes deployment. */
export function verifyDesktopCliVersion(version: string, publicRepo: string, run: Runner = runCommand, scratchParent = tmpdir()): boolean {
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version) || !/^[\w.-]+\/[\w.-]+$/.test(publicRepo)) return false;
  const root = mkdtempSync(join(scratchParent, 'desktop-cli-version-'));
  try {
    const home = join(root, 'home');
    const prefix = join(root, 'prefix');
    mkdirSync(home);
    const env = { ...firstRunEnvironment(home), ELANOUS_INSTALL_PREFIX: prefix, ELANOUS_INSTALL_SOURCE: '', ELANOUS_VERSION: version, SHELL: process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash' };
    const url = `https://github.com/${publicRepo}/releases/download/v${version}/install.sh`;
    const download = run('curl', ['-fsSL', url], home);
    if (download.status !== 0) return false;
    const install = run('bash', ['-s', '--', '--yes', '--no-modify-path', '--no-setup'], home, { env, input: download.stdout });
    if (install.status !== 0) return false;
    const probe = run(join(prefix, 'bin', 'elanous'), ['--version'], home, { env });
    return probe.status === 0 && parseInstalledVersionLine(probe.stdout.trim())?.version === version;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [version, repo] = process.argv.slice(2);
  const ok = !!version && !!repo && verifyDesktopCliVersion(version, repo);
  console.log(ok ? `Published CLI version ${version} verified` : `Published CLI version ${version ?? ''} could not be verified`);
  process.exitCode = ok ? 0 : 1;
}
