import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSourceTreePolicy, sanitizeSourceTree } from './cloud-vm-ready.js';
import {
  buildNativeBundle,
  loadNativeBundlePolicy,
  nativeBundleKey,
  validateBundleEntries,
} from './native-bundle.js';

const MODULES = ['node-pty', 'keytar', 'utf-8-validate', 'bufferutil'] as const;

function makeBuilderRepo(root: string, lockContent = 'lock-v1\n'): void {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'bun.lock'), lockContent, 'utf8');
  for (const mod of MODULES) {
    const buildDir = join(root, 'node_modules', mod, 'build', 'Release');
    mkdirSync(buildDir, { recursive: true });
    writeFileSync(join(buildDir, `${mod}.node.js`), `module.exports = { ok: true, mod: ${JSON.stringify(mod)} };\n`, 'utf8');
  }
}

describe('SPOT-TOOLS-PREBUILT native-bundle', () => {
  test('policy loads from graphs/policies/cloud-vm-hand-ready.yaml with clamped TTL', () => {
    const policy = loadNativeBundlePolicy();
    expect(policy.modules).toEqual(['node-pty', 'keytar', 'utf-8-validate', 'bufferutil']);
    expect(policy.architectures).toEqual(['linux-arm64', 'linux-x64']);
    expect(policy.bucket).toBe('gs://elanous-spot-cells');
    expect(policy.signedUrlTtlSec).toBe(900);
  });

  test('builds per-arch/node/libc/lockfile bundles, reuses identical key, rebuilds on lock change, and rejects forbidden entries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'native-bundle-test-'));
    try {
      const repo = join(dir, 'repo');
      const outDir = join(dir, 'bundles');
      makeBuilderRepo(repo, 'lock-v1\n');

      const arm = buildNativeBundle({
        repoRoot: repo,
        outDir,
        nodeVersion: 'v25.8.2',
        arch: 'aarch64',
        libc: 'glibc',
        buildHost: 'builder-arm64-1',
        command: 'bun run build:native-bundle',
      });
      const x64 = buildNativeBundle({
        repoRoot: repo,
        outDir,
        nodeVersion: 'v25.8.2',
        arch: 'x86_64',
        libc: 'glibc',
        buildHost: 'builder-x64-1',
        command: 'bun run build:native-bundle',
      });

      expect(arm.reused).toBe(false);
      expect(x64.reused).toBe(false);
      expect(arm.key).not.toBe(x64.key);
      expect(arm.manifest.buildHost).toBe('builder-arm64-1');
      expect(arm.manifest.command).toBe('bun run build:native-bundle');
      expect(arm.manifest.files.every(f => MODULES.some(m => f.startsWith(`node_modules/${m}/build/`)))).toBe(true);

      const armAgain = buildNativeBundle({
        repoRoot: repo,
        outDir,
        nodeVersion: 'v25.8.2',
        arch: 'arm64',
        libc: 'glibc',
        buildHost: 'builder-arm64-1',
      });
      expect(armAgain.reused).toBe(true);
      expect(armAgain.sha256).toBe(arm.sha256);

      writeFileSync(join(repo, 'bun.lock'), 'lock-v2\n', 'utf8');
      const armV2 = buildNativeBundle({
        repoRoot: repo,
        outDir,
        nodeVersion: 'v25.8.2',
        arch: 'arm64',
        libc: 'glibc',
        buildHost: 'builder-arm64-1',
      });
      expect(armV2.reused).toBe(false);
      expect(armV2.key).not.toBe(arm.key);

      expect(validateBundleEntries(['node_modules/node-pty/build/Release/pty.node', '.env'])).toMatchObject({
        ok: false,
        reason: 'forbidden-bundle-entries',
        forbidden: ['.env'],
      });
      expect(validateBundleEntries(['node_modules/node-pty/src/index.ts'])).toMatchObject({
        ok: false,
        reason: 'forbidden-bundle-entries',
      });
      expect(nativeBundleKey({ nodeVersion: '25.8.2', arch: 'arm64', libc: 'glibc', lockHash: 'a'.repeat(64) }))
        .toBe(`node-25.8.2-linux-arm64-glibc-${'a'.repeat(16)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('spot installs prebuilt bundle without compiling and falls back with reason on wrong sha256 or missing bundle', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spot-bundle-install-'));
    try {
      const builderRepo = join(dir, 'builder');
      const outDir = join(dir, 'bundles');
      makeBuilderRepo(builderRepo, 'lock\n');
      const built = buildNativeBundle({
        repoRoot: builderRepo,
        outDir,
        nodeVersion: '25.8.2',
        arch: 'arm64',
        libc: 'glibc',
        buildHost: 'builder-1',
      });

      const setupSpot = (name: string) => {
        const home = join(dir, name);
        const origin = join(home, 'origin');
        const mirror = join(home, 'mirror');
        const bin = join(home, 'bin');
        mkdirSync(bin, { recursive: true });
        const sh = (cmd: string) => spawnSync('bash', ['-c', cmd], { cwd: home, encoding: 'utf8' });
        const git = 'git -c user.name=t -c user.email=t@t';
        expect(sh(`git init -q -b main origin && cd origin && printf 'node_modules\\n' > .gitignore && printf 'lock\\n' > bun.lock && ${git} add -A && ${git} commit -qm init`).status).toBe(0);
        expect(sh(`git clone -q --bare origin mirror && git config --file config 'url.${mirror}.insteadOf' '${origin}'`).status).toBe(0);
        writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o755 });
        writeFileSync(join(bin, 'bun'), `#!/bin/bash
echo "$*" >> "$HOME/bun-calls"
if [ "$1" = x ]; then touch "$HOME/gyp-called"; exit 0; fi
mkdir -p node_modules/.bin
printf '#!/bin/sh\\nexit 0\\n' > node_modules/.bin/tsc
chmod +x node_modules/.bin/tsc
for mod in node-pty keytar utf-8-validate bufferutil; do
  mkdir -p "node_modules/$mod"
  if [[ "$*" == *"--ignore-scripts"* ]]; then
    printf 'module.exports = require("./build/Release/%s.node.js");\\n' "$mod" > "node_modules/$mod/index.js"
  else
    printf 'module.exports = { compiled: true };\\n' > "node_modules/$mod/index.js"
  fi
done
exit 0
`, { mode: 0o755 });
        const head = spawnSync('git', ['-C', origin, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
        const run = (_host: string, script: string, args: readonly string[]) => {
          const r = spawnSync('bash', ['-s', '--', ...args], {
            input: script,
            encoding: 'utf8',
            env: { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: join(home, 'config'), PATH: `${bin}:${process.env.PATH}` },
          });
          return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
        };
        return { home, origin, head, run };
      };

      // 1. Valid bundle: installs without compiling (no gyp-called)
      const s1 = setupSpot('spot-valid');
      const okRes = sanitizeSourceTree('spot-1', 'linux', { ...loadSourceTreePolicy(), origin: s1.origin }, s1.run, s1.head, {
        url: `file://${built.bundlePath}`,
        sha256: built.sha256,
        key: built.key,
      });
      expect(okRes).toMatchObject({ ok: true, remediated: true, bundleStatus: 'installed' });
      expect(existsSync(join(s1.home, 'gyp-called'))).toBe(false);
      expect(readFileSync(join(s1.home, 'bun-calls'), 'utf8')).toContain('--ignore-scripts');

      // 2. Wrong sha256: falls back to compiling with reason recorded
      const s2 = setupSpot('spot-bad-sha');
      const badSha = sanitizeSourceTree('spot-2', 'linux', { ...loadSourceTreePolicy(), origin: s2.origin }, s2.run, s2.head, {
        url: `file://${built.bundlePath}`,
        sha256: '0'.repeat(64),
        key: built.key,
      });
      expect(badSha).toMatchObject({ ok: true, remediated: true, bundleStatus: 'fallback', fallbackReason: 'sha256-mismatch' });
      expect(existsSync(join(s2.home, 'gyp-called'))).toBe(true);

      // 3. Missing bundle: falls back to compiling with reason recorded
      const s3 = setupSpot('spot-missing');
      const missingRes = sanitizeSourceTree('spot-3', 'linux', { ...loadSourceTreePolicy(), origin: s3.origin }, s3.run, s3.head, {
        url: '',
        sha256: '',
      });
      expect(missingRes).toMatchObject({ ok: true, remediated: true, bundleStatus: 'fallback', fallbackReason: 'missing' });
      expect(existsSync(join(s3.home, 'gyp-called'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
