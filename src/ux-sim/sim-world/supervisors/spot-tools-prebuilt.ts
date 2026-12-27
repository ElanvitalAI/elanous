// SPOT-TOOLS-PREBUILT — Prebuilt native modules for spots
// Drives the real buildNativeBundle + validateBundleEntries + sanitizeSourceTree paths against synthetic
// spot hosts in ctx.universeRoot (10 consecutive spots ready without compiling, plus tampering, stale lockfile,
// interrupted download, spot reclamation cleanup, and forbidden bundle entry rejections).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSourceTreePolicy, sanitizeSourceTree, type SourceTreeExec } from '../../../kit/remote-hand/cloud-vm-ready.js';
import { buildNativeBundle, validateBundleEntries } from '../../../kit/remote-hand/native-bundle.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MODULES = ['node-pty', 'keytar', 'utf-8-validate', 'bufferutil'] as const;

function makeBuilderRepo(root: string, lockContent: string): void {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'bun.lock'), lockContent, 'utf8');
  for (const mod of MODULES) {
    const buildDir = join(root, 'node_modules', mod, 'build', 'Release');
    mkdirSync(buildDir, { recursive: true });
    writeFileSync(join(buildDir, `${mod}.node.js`), `module.exports = { prebuilt: true, mod: ${JSON.stringify(mod)} };\n`, 'utf8');
  }
}

function makeSpotHost(home: string, preseedStaleTemp = false): { origin: string; head: string; run: SourceTreeExec } {
  const origin = join(home, 'origin');
  const mirror = join(home, 'mirror');
  const bin = join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  const sh = (cmd: string) => {
    const r = spawnSync('bash', ['-c', cmd], { cwd: home, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`setup failed (${cmd}): ${r.stderr}`);
  };
  const git = 'git -c user.name=sim -c user.email=sim@example.invalid';
  sh(`git init -q -b main origin && cd origin && printf 'node_modules\\n' > .gitignore && printf 'lock-v1\\n' > bun.lock && ${git} add -A && ${git} commit -qm init`);
  sh(`git clone -q --bare origin mirror && git config --file config 'url.${mirror}.insteadOf' '${origin}'`);
  writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o755 });
  writeFileSync(join(bin, 'bun'), `#!/bin/bash
echo "$*" >> "$HOME/bun-calls"
if [ "$1" = x ]; then touch "$HOME/gyp-compiled"; exit 0; fi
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
  if (preseedStaleTemp) {
    const repo = join(home, 'source', 'elanous-agent');
    sh(`git clone -q "${origin}" "${repo}" && touch "${repo}/.git/elanous-source-tree-managed"`);
    mkdirSync(join(repo, '.native-bundle-stage.stale'), { recursive: true });
    mkdirSync(join(repo, 'node_modules', 'node-pty', '.build.tmp.99999'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', 'node-pty', '.build.tmp.99999', 'partial.node'), 'partial', 'utf8');
  }
  const head = spawnSync('git', ['-C', origin, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const run: SourceTreeExec = (_host, script, args) => {
    const r = spawnSync('bash', ['-s', '--', ...args], {
      input: script,
      encoding: 'utf8',
      env: { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: join(home, 'config'), PATH: `${bin}:${process.env.PATH}` },
      timeout: 30_000,
    });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  return { origin, head, run };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-TOOLS-PREBUILT',
    title: 'Prebuilt native modules for spots',
    async run(ctx) {
      const builderRepo = join(ctx.universeRoot, 'builder-repo');
      const outDir = join(ctx.universeRoot, 'bundles');
      makeBuilderRepo(builderRepo, 'lock-v1\n');

      // 1. Build bundles for linux-arm64 and linux-x64, verify key changes on lockfile change, and reject forbidden entries.
      const arm = buildNativeBundle({
        repoRoot: builderRepo,
        outDir,
        nodeVersion: 'v25.8.2',
        arch: 'arm64',
        libc: 'glibc',
        buildHost: 'hq-builder-arm64',
        command: 'bun run build:native-bundle',
      });
      const x64 = buildNativeBundle({
        repoRoot: builderRepo,
        outDir,
        nodeVersion: 'v25.8.2',
        arch: 'x64',
        libc: 'glibc',
        buildHost: 'hq-builder-x64',
        command: 'bun run build:native-bundle',
      });
      if (arm.key === x64.key) return simWorldFailure('arm64 and x64 bundle keys must differ', JSON.stringify({ arm: arm.key, x64: x64.key }));
      if (!arm.manifest.buildHost || !arm.manifest.command) return simWorldFailure('manifest must record buildHost and command', JSON.stringify(arm.manifest));

      const forbidden = validateBundleEntries([...arm.manifest.files, '.env', 'src/index.ts']);
      if (forbidden.ok) return simWorldFailure('builder must refuse files outside the four build folders', JSON.stringify(forbidden));

      writeFileSync(join(builderRepo, 'bun.lock'), 'lock-v2\n', 'utf8');
      const staleCheck = buildNativeBundle({
        repoRoot: builderRepo,
        outDir,
        nodeVersion: 'v25.8.2',
        arch: 'arm64',
        libc: 'glibc',
        buildHost: 'hq-builder-arm64',
      });
      if (staleCheck.reused || staleCheck.key === arm.key) {
        return simWorldFailure('changed bun.lock must build a new bundle key', JSON.stringify({ old: arm.key, next: staleCheck.key }));
      }

      // 2. Ten consecutive spots become ready using the prebuilt hash-checked bundle without compiling.
      const policy = loadSourceTreePolicy();
      const prebuiltTimingsMs: number[] = [];
      let readyCount = 0;
      for (let i = 1; i <= 10; i++) {
        const spotHome = join(ctx.universeRoot, `spot-${i}`);
        const spot = makeSpotHost(spotHome, i === 10); // spot 10 also verifies clean recovery after reclamation
        const bundle = i % 2 === 0 ? x64 : arm;
        const t0 = Date.now();
        const res = sanitizeSourceTree(`spot-${i}`, 'linux', { ...policy, origin: spot.origin }, spot.run, spot.head, {
          url: `file://${bundle.bundlePath}`,
          sha256: bundle.sha256,
          key: bundle.key,
        });
        prebuiltTimingsMs.push(Date.now() - t0);
        if (!res.ok || res.bundleStatus !== 'installed') {
          return simWorldFailure(`spot-${i} must install prebuilt bundle without compiling`, JSON.stringify(res));
        }
        if (existsSync(join(spotHome, 'gyp-compiled'))) {
          return simWorldFailure(`spot-${i} compiled native modules despite valid prebuilt bundle`, JSON.stringify(res));
        }
        if (i === 10) {
          const repoDir = join(spotHome, 'source', 'elanous-agent');
          if (readdirSync(repoDir).some(f => f.startsWith('.native-bundle-stage.'))) {
            return simWorldFailure('reclaimed spot left stale staging dir', JSON.stringify(readdirSync(repoDir)));
          }
          if (existsSync(join(repoDir, 'node_modules', 'node-pty', '.build.tmp.99999'))) {
            return simWorldFailure('reclaimed spot left partial build.tmp dir');
          }
        }
        readyCount++;
      }
      if (readyCount !== 10) return simWorldFailure('expected 10 consecutive ready spots', JSON.stringify({ readyCount }));

      // 3. Tampered / wrong sha256, missing bundle, and interrupted download fall back to compiling with reason recorded.
      const tamperedHome = join(ctx.universeRoot, 'spot-tampered');
      const tamperedSpot = makeSpotHost(tamperedHome);
      const tCompile0 = Date.now();
      const tamperedRes = sanitizeSourceTree('spot-tampered', 'linux', { ...policy, origin: tamperedSpot.origin }, tamperedSpot.run, tamperedSpot.head, {
        url: `file://${arm.bundlePath}`,
        sha256: 'f'.repeat(64),
        key: arm.key,
      });
      const compileTimingMs = Date.now() - tCompile0;
      if (!tamperedRes.ok || tamperedRes.bundleStatus !== 'fallback' || tamperedRes.fallbackReason !== 'sha256-mismatch') {
        return simWorldFailure('tampered bundle must fall back to compiling with sha256-mismatch recorded', JSON.stringify(tamperedRes));
      }
      if (!existsSync(join(tamperedHome, 'gyp-compiled'))) {
        return simWorldFailure('tampered bundle did not trigger compile fallback', JSON.stringify(tamperedRes));
      }

      const missingHome = join(ctx.universeRoot, 'spot-missing');
      const missingSpot = makeSpotHost(missingHome);
      const missingRes = sanitizeSourceTree('spot-missing', 'linux', { ...policy, origin: missingSpot.origin }, missingSpot.run, missingSpot.head, {
        url: '',
        sha256: '',
      });
      if (!missingRes.ok || missingRes.bundleStatus !== 'fallback' || missingRes.fallbackReason !== 'missing') {
        return simWorldFailure('missing bundle must fall back to compiling with missing recorded', JSON.stringify(missingRes));
      }

      const interruptedHome = join(ctx.universeRoot, 'spot-interrupted');
      const interruptedSpot = makeSpotHost(interruptedHome);
      const interruptedRes = sanitizeSourceTree('spot-interrupted', 'linux', { ...policy, origin: interruptedSpot.origin }, interruptedSpot.run, interruptedSpot.head, {
        url: `file://${join(outDir, 'nonexistent-interrupted.tar.gz')}`,
        sha256: arm.sha256,
      });
      if (!interruptedRes.ok || interruptedRes.bundleStatus !== 'fallback' || interruptedRes.fallbackReason !== 'download-failed') {
        return simWorldFailure('interrupted download must fall back with download-failed recorded', JSON.stringify(interruptedRes));
      }

      ctx.recorder.event('spot-tools-prebuilt', {
        readyCount,
        humanAssisted: 0,
        prebuiltAvgMs: Math.round(prebuiltTimingsMs.reduce((a, b) => a + b, 0) / prebuiltTimingsMs.length),
        compileFallbackMs: compileTimingMs,
        tamperedReason: tamperedRes.fallbackReason,
        missingReason: missingRes.fallbackReason,
        interruptedReason: interruptedRes.fallbackReason,
      });
      return { ok: true };
    },
  },
];
