// INSTALLER-BUN-PIN-MATCH-1 — Verify the sourceable installer .bun-version pinning contract
// under isolated HOME/PREFIX with stubbed network (curl) boundaries.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const INSTALLER = join(REPO_ROOT, 'scripts/install.sh');
const RED_REASON = 'installer did not select the source archive Bun pin';

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function readGitCommit(): string | null {
  const out = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const sha = out.stdout?.trim() ?? '';
  return out.status === 0 && /^[0-9a-f]{40}$/u.test(sha) ? sha : null;
}

export function buildSourceArchive(root: string, archiveBunPin: string): string {
  const stage = join(root, 'pkg-stage');
  const pkg = join(stage, 'package');
  mkdirSync(join(pkg, 'bin'), { recursive: true });
  mkdirSync(join(pkg, 'scripts'), { recursive: true });
  // 12bd50abf7: the sourceable installer reads .bun-version beside its own archive.
  copyFileSync(INSTALLER, join(pkg, 'scripts/install.sh'));
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'elanous', version: '0.4.9', bin: { elanous: 'bin/elanous.mjs' } }));
  writeFileSync(join(pkg, '.bun-version'), `${archiveBunPin}\n`);
  writeFileSync(join(pkg, 'bin/elanous.mjs'), '#!/usr/bin/env bun\n');
  const tgz = join(root, 'elanous-fixture.tgz');
  const pack = spawnSync('tar', ['-czf', tgz, '-C', stage, 'package'], { encoding: 'utf8' });
  if (pack.status !== 0) throw new Error(`tar fixture failed: ${pack.stderr}`);
  return tgz;
}

function stubBunScript(selfPathExpr: string, reportedVersion: string, archiveTgz: string, realBunExec: string): string {
  return [
    '#!/bin/sh',
    'if [ "${1:-}" = "--version" ]; then',
    `  printf '%s\\n' ${shellQuote(reportedVersion)}`,
    '  exit 0',
    'fi',
    'if [ "${1:-}" = "-e" ] && printf "%s" "${2:-}" | grep -q "process.execPath"; then',
    `  printf '%s' ${selfPathExpr}`,
    '  exit 0',
    'fi',
    'if [ "${1:-}" = "add" ]; then',
    '  mkdir -p "$PWD/node_modules"',
    `  tar -xzf ${shellQuote(archiveTgz)} -C "$PWD/node_modules" && mv "$PWD/node_modules/package" "$PWD/node_modules/elanous"`,
    '  exit $?',
    'fi',
    'case "${1:-}" in',
    '  */elanous.mjs) exit 0 ;;',
    'esac',
    `exec ${shellQuote(realBunExec)} "$@"`,
  ].join('\n') + '\n';
}

export interface InstallerPinProbe {
  readonly status: number | null;
  readonly stderr: string;
  readonly curlCalls: readonly string[];
  readonly bootstrapArgs: readonly string[];
  readonly pinnedBunInstalled: boolean;
  readonly wrapperText: string;
}

export function runInstallerPinProbe(root: string, opts: { readonly archivePin: string; readonly existingPathBunVersion?: string }): InstallerPinProbe {
  const home = join(root, 'home');
  const prefix = join(root, 'prefix');
  const bunInstall = join(home, '.bun');
  const stubBin = join(root, 'stub-bin');
  mkdirSync(home, { recursive: true });
  mkdirSync(stubBin, { recursive: true });

  const archiveTgz = buildSourceArchive(root, opts.archivePin);
  const curlLog = join(root, 'curl-calls.log');
  const bootstrapLog = join(root, 'bootstrap-args.log');
  writeFileSync(curlLog, '');
  writeFileSync(bootstrapLog, '');

  const bootstrapScript = [
    `printf '%s\\n' "$*" >> ${shellQuote(bootstrapLog)}`,
    'BUN_DIR="${BUN_INSTALL:-$HOME/.bun}/bin"',
    'mkdir -p "$BUN_DIR"',
    `cat > "$BUN_DIR/bun" <<'STUB_EOF'`,
    stubBunScript('"${BUN_INSTALL:-$HOME/.bun}/bin/bun"', opts.archivePin, archiveTgz, process.execPath).trimEnd(),
    'STUB_EOF',
    'chmod 755 "$BUN_DIR/bun"',
  ].join('\n');

  const curlStub = join(stubBin, 'curl');
  writeFileSync(
    curlStub,
    [
      '#!/bin/sh',
      `printf '%s\\n' "$*" >> ${shellQuote(curlLog)}`,
      "cat <<'BOOTSTRAP_EOF'",
      bootstrapScript,
      'BOOTSTRAP_EOF',
    ].join('\n') + '\n',
  );
  chmodSync(curlStub, 0o755);

  if (opts.existingPathBunVersion) {
    const pathBunDir = join(root, 'path-bun-bin');
    mkdirSync(pathBunDir, { recursive: true });
    const pathBun = join(pathBunDir, 'bun');
    writeFileSync(pathBun, stubBunScript(shellQuote(pathBun), opts.existingPathBunVersion, archiveTgz, process.execPath));
    chmodSync(pathBun, 0o755);
  }

  const extraPath = opts.existingPathBunVersion ? `${join(root, 'path-bun-bin')}:` : '';
  const result = spawnSync('/bin/bash', [join(root, 'pkg-stage/package/scripts/install.sh'), '--yes', '--no-modify-path', '--no-setup', '--source', archiveTgz], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_CACHE_HOME: join(home, '.cache'),
      BUN_INSTALL: bunInstall,
      ELANOUS_INSTALL_PREFIX: prefix,
      ELANOUS_INSTALL_LANG: 'en',
      PATH: `${stubBin}:${extraPath}/usr/bin:/bin`,
      TMPDIR: root,
    },
  });

  const wrapperPath = join(prefix, 'bin', 'elanous');
  return {
    status: result.status,
    stderr: result.stderr ?? '',
    curlCalls: readFileSync(curlLog, 'utf8').split('\n').filter(Boolean),
    bootstrapArgs: readFileSync(bootstrapLog, 'utf8').split('\n').filter(Boolean),
    pinnedBunInstalled: existsSync(join(bunInstall, 'bin', 'bun')),
    wrapperText: existsSync(wrapperPath) ? readFileSync(wrapperPath, 'utf8') : '',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'INSTALLER-BUN-PIN-REPRO',
    title: 'The sourceable installer pins bootstrap and wrapper to its archive version',
    async run(ctx) {
      const missingCase = runInstallerPinProbe(join(ctx.universeRoot, 'missing-bun'), { archivePin: '1.4.9' });
      const mismatchCase = runInstallerPinProbe(join(ctx.universeRoot, 'mismatch-bun'), {
        archivePin: '1.4.2',
        existingPathBunVersion: '1.4.5',
      });

      const requestedPin = missingCase.bootstrapArgs[0] ?? '';
      const ignoredArchivePin = missingCase.status !== 0 || requestedPin !== 'bun-v1.4.9'
        || !missingCase.wrapperText.includes('/home/.bun/bin/bun') ? 1 : 0;
      const skippedMismatchPin = mismatchCase.status !== 0 || !mismatchCase.pinnedBunInstalled
        || mismatchCase.bootstrapArgs.join(',') !== 'bun-v1.4.2'
        || !mismatchCase.wrapperText.includes('/home/.bun/bin/bun')
        || mismatchCase.wrapperText.includes('path-bun-bin/bun') ? 1 : 0;

      ctx.recorder.event('installer-bun-pin:baseline', {
        commit: readGitCommit(),
        missingCase: {
          status: missingCase.status,
          archivePin: '1.4.9',
          bootstrapArgs: missingCase.bootstrapArgs,
          curlCalls: missingCase.curlCalls,
          stderr: missingCase.stderr,
        },
        mismatchCase: {
          status: mismatchCase.status,
          archivePin: '1.4.2',
          existingPathBunVersion: '1.4.5',
          pinnedBunInstalled: mismatchCase.pinnedBunInstalled,
          bootstrapArgs: mismatchCase.bootstrapArgs,
          wrapperUsesPathBun: mismatchCase.wrapperText.includes('path-bun-bin/bun'),
        },
      });
      ctx.recorder.event('simkit.metric', {
        ignored_archive_pin: ignoredArchivePin,
        skipped_mismatch_pin: skippedMismatchPin,
      });

      if (ignoredArchivePin === 1 || skippedMismatchPin === 1) {
        return {
          ok: false,
          reason: RED_REASON,
          diff: `missingCase.bootstrapArgs=${JSON.stringify(missingCase.bootstrapArgs)}, mismatchCase.pinnedBunInstalled=${mismatchCase.pinnedBunInstalled}`,
        };
      }
      return { ok: true };
    },
  },
];
