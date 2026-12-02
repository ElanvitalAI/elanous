// APP-DEPLOY-BUILD-SANDBOX-RUNNER — verifies Bubblewrap namespace, single-appRoot write boundary,
// dedicated unprivileged account enforcement, and fail-closed rejections without ever running unsandboxed.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

const RUNNER_PATH = join(import.meta.dir, 'app-build-sandbox-runner.sh');
const roots: string[] = [];

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'app-build-sandbox-'));
  roots.push(root);
  const appRoot = join(root, 'app-workspace');
  const captureFile = join(root, 'bwrap-argv.txt');
  const fakeBwrap = join(root, 'fake-bwrap');
  // Create appRoot + fake bwrap executable that logs every argv item on its own line.
  spawnSync('mkdir', ['-p', appRoot]);
  writeFileSync(
    fakeBwrap,
    `#!/usr/bin/env bash\nset -euo pipefail\nprintf '%s\\n' "$@" > "${captureFile}"\n`,
    { mode: 0o755 },
  );
  chmodSync(fakeBwrap, 0o755);
  return { root, appRoot: realpathSync(appRoot), captureFile, fakeBwrap };
}

function runSandbox(args: readonly string[], extraEnv: Record<string, string | undefined> = {}) {
  return spawnSync('bash', [RUNNER_PATH, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
    timeout: 15_000, // 출처: #37155 sandbox wrapper invocation bound
  });
}

describe('APP-DEPLOY-BUILD-SANDBOX-RUNNER: Bubblewrap namespace + unprivileged account isolation', () => {
  test('isolates environment, network, processes, and restricts write mount exclusively to canonical appRoot', () => {
    const fx = makeFixture();
    const currentUser = userInfo().username;
    const result = runSandbox(
      ['--app-root', fx.appRoot, '--user', currentUser, '--bwrap', fx.fakeBwrap, '--', 'bun', 'run', 'build'],
      {
        OPENAI_API_KEY: 'sk-secret-must-not-leak',
        AWS_SECRET_ACCESS_KEY: 'aws-secret-must-not-leak',
        ELANOUS_ELS_OWNER_TOKEN: 'owner-token-must-not-leak',
      },
    );
    expect(result.status).toBe(0);
    const argv = readFileSync(fx.captureFile, 'utf8').trim().split('\n');

    // Environment isolation: --clearenv + minimal allowlist, zero leaked secrets
    expect(argv).toContain('--clearenv');
    expect(argv.join('\n')).not.toContain('sk-secret-must-not-leak');
    expect(argv.join('\n')).not.toContain('aws-secret-must-not-leak');
    expect(argv.join('\n')).not.toContain('owner-token-must-not-leak');

    const homeIdx = argv.indexOf('HOME');
    expect(homeIdx).not.toBe(-1);
    expect(argv[homeIdx + 1]).toBe(join(fx.appRoot, '.sandbox-home'));
    const tmpIdx = argv.indexOf('TMPDIR');
    expect(tmpIdx).not.toBe(-1);
    expect(argv[tmpIdx + 1]).toBe(join(fx.appRoot, '.sandbox-tmp'));
    expect(existsSync(join(fx.appRoot, '.sandbox-home'))).toBe(true);
    expect(existsSync(join(fx.appRoot, '.sandbox-tmp'))).toBe(true);

    // Filesystem isolation: read-only root + tmpfs /tmp + single writable --bind for canonical appRoot
    const roBindIdx = argv.indexOf('--ro-bind');
    expect(roBindIdx).not.toBe(-1);
    expect(argv.slice(roBindIdx, roBindIdx + 3)).toEqual(['--ro-bind', '/', '/']);
    const bindIndices = argv.flatMap((token, i) => (token === '--bind' ? [i] : []));
    expect(bindIndices).toHaveLength(1);
    expect(argv.slice(bindIndices[0]!, bindIndices[0]! + 3)).toEqual(['--bind', fx.appRoot, fx.appRoot]);
    const chdirIdx = argv.indexOf('--chdir');
    expect(argv.slice(chdirIdx, chdirIdx + 2)).toEqual(['--chdir', fx.appRoot]);
    const tmpfsIdx = argv.indexOf('--tmpfs');
    expect(argv.slice(tmpfsIdx, tmpfsIdx + 2)).toEqual(['--tmpfs', '/tmp']);

    // Network, process, session, and capability isolation
    expect(argv).toContain('--unshare-net');
    expect(argv).toContain('--unshare-pid');
    expect(argv).toContain('--unshare-ipc');
    expect(argv).toContain('--unshare-uts');
    expect(argv).toContain('--new-session');
    expect(argv).toContain('--die-with-parent');
    const capIdx = argv.indexOf('--cap-drop');
    expect(argv.slice(capIdx, capIdx + 2)).toEqual(['--cap-drop', 'ALL']);

    // Build command preserved verbatim after `--`
    const sepIdx = argv.indexOf('--');
    expect(sepIdx).not.toBe(-1);
    expect(argv.slice(sepIdx + 1)).toEqual(['bun', 'run', 'build']);
  });

  test('fails closed on root/invalid user, symlink or system appRoot, user mismatch, and missing bwrap', () => {
    const fx = makeFixture();
    const currentUser = userInfo().username;

    // 1. Privileged or malformed user names refused before launching bwrap
    for (const badUser of ['root', '0', 'bad;user', '../root']) {
      const res = runSandbox(['--app-root', fx.appRoot, '--user', badUser, '--bwrap', fx.fakeBwrap, '--', 'bun', 'run', 'build']);
      expect(res.status).toBe(2);
      expect(existsSync(fx.captureFile)).toBe(false);
    }

    // 2. Unprivileged account mismatch refused when running non-root
    const mismatch = runSandbox(['--app-root', fx.appRoot, '--user', 'other_unpriv_builder', '--bwrap', fx.fakeBwrap, '--', 'bun', 'run', 'build']);
    expect(mismatch.status).toBe(2);
    expect(mismatch.stderr).toContain('does not match required sandbox user');
    expect(existsSync(fx.captureFile)).toBe(false);

    // 3. Symlink appRoot refused
    const symlinkAppRoot = join(fx.root, 'app-link');
    symlinkSync(fx.appRoot, symlinkAppRoot);
    const linkRes = runSandbox(['--app-root', symlinkAppRoot, '--user', currentUser, '--bwrap', fx.fakeBwrap, '--', 'bun', 'run', 'build']);
    expect(linkRes.status).toBe(2);
    expect(linkRes.stderr).toContain('refusing symlink appRoot');
    expect(existsSync(fx.captureFile)).toBe(false);

    // 4. System root directory refused (/usr is a real non-symlink directory on both macOS and Linux)
    const sysRes = runSandbox(['--app-root', '/usr', '--user', currentUser, '--bwrap', fx.fakeBwrap, '--', 'bun', 'run', 'build']);
    expect(sysRes.status).toBe(2);
    expect(sysRes.stderr).toContain('refusing system path');
    expect(existsSync(fx.captureFile)).toBe(false);

    // 5. Missing/non-executable bwrap fails closed (never runs build command unsandboxed)
    const marker = join(fx.appRoot, 'unsandboxed-ran.txt');
    const noBwrap = runSandbox(['--app-root', fx.appRoot, '--user', currentUser, '--bwrap', join(fx.root, 'missing-bwrap'), '--', 'touch', marker]);
    expect(noBwrap.status).toBe(2);
    expect(noBwrap.stderr).toContain('not executable');
    expect(existsSync(marker)).toBe(false);

    // 6. Symlink bwrap binary refused
    const symlinkBwrap = join(fx.root, 'bwrap-link');
    symlinkSync(fx.fakeBwrap, symlinkBwrap);
    const linkBwrap = runSandbox(['--app-root', fx.appRoot, '--user', currentUser, '--bwrap', symlinkBwrap, '--', 'bun', 'run', 'build']);
    expect(linkBwrap.status).toBe(2);
    expect(linkBwrap.stderr).toContain('refusing symlink bwrap');
  });
});
