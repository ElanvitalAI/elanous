import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

interface SmokeCliOutput {
  readonly required?: boolean;
  readonly ok?: boolean;
  readonly skipped?: boolean;
  readonly exitCode?: number;
  readonly command?: string;
  readonly reason?: string;
}

function setupBunShim(universeRoot: string): string {
  const shimDir = join(universeRoot, 'bin');
  mkdirSync(shimDir, { recursive: true });
  const shimPath = join(shimDir, 'bun');
  writeFileSync(
    shimPath,
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'mode="${SMOKE_SHIM_MODE:-pass}"',
      'if [ "$mode" = "fail-if-called" ]; then',
      '  echo "unexpected bun invocation: $*" >&2',
      '  exit 99',
      'fi',
      'if [ "${1:-}" != "run" ] || [ "${2:-}" != "dist:win" ]; then',
      '  echo "unexpected command: bun $*" >&2',
      '  exit 127',
      'fi',
      'if [ "$mode" = "pass" ]; then',
      '  echo "dist:win ok"',
      '  exit 0',
      'fi',
      'echo "makensis ok"',
      'echo "dist:win failed despite makensis success" >&2',
      'exit 2',
      '',
    ].join('\n'),
  );
  chmodSync(shimPath, 0o755);
  return shimDir;
}

function runSmokeCli(
  scriptPath: string,
  shimDir: string,
  cwd: string,
  mode: 'fail-if-called' | 'pass' | 'fail',
  changedFiles: readonly string[],
): { readonly status: number; readonly parsed: SmokeCliOutput; readonly raw: string } {
  const result = spawnSync(process.execPath, [scriptPath, '--files', changedFiles.join(',')], {
    cwd,
    env: {
      ...process.env,
      PATH: `${shimDir}:${process.env.PATH ?? ''}`,
      SMOKE_SHIM_MODE: mode,
    },
    encoding: 'utf8',
  });
  const stdout = result.stdout ?? '';
  const parsed = JSON.parse(stdout) as SmokeCliOutput;
  return { status: result.status ?? 1, parsed, raw: stdout };
}

async function runScene(ctx: Parameters<SimWorldScenario['run']>[0]): Promise<SimWorldScenarioOutcome> {
  const scriptPath = resolve('apps/desktop/scripts/win-build-smoke.ts');
  const shimDir = setupBunShim(ctx.universeRoot);

  const unrelated = runSmokeCli(scriptPath, shimDir, ctx.universeRoot, 'fail-if-called', [
    'src/cli.ts',
    'apps/desktop/src/main.ts',
  ]);
  if (
    unrelated.status !== 0 ||
    unrelated.parsed.required !== false ||
    unrelated.parsed.ok !== true ||
    unrelated.parsed.skipped !== true ||
    unrelated.parsed.exitCode !== 0 ||
    unrelated.parsed.reason !== 'no-installer-changes'
  ) {
    return { ok: false, reason: 'unrelated change altered main behavior', diff: unrelated.raw };
  }
  ctx.recorder.event('win_build_smoke.unrelated', { skipped: unrelated.parsed.skipped, ok: unrelated.parsed.ok });

  const installerPass = runSmokeCli(scriptPath, shimDir, ctx.universeRoot, 'pass', [
    'apps/desktop/build/installer.nsh',
  ]);
  if (
    installerPass.status !== 0 ||
    installerPass.parsed.required !== true ||
    installerPass.parsed.ok !== true ||
    installerPass.parsed.skipped !== false ||
    installerPass.parsed.exitCode !== 0 ||
    installerPass.parsed.command !== 'bun run dist:win' ||
    installerPass.parsed.reason !== 'dist-win-passed'
  ) {
    return { ok: false, reason: 'installer pass mismatch', diff: installerPass.raw };
  }
  ctx.recorder.event('win_build_smoke.installer_pass', {
    ok: installerPass.parsed.ok,
    command: installerPass.parsed.command,
  });

  const builderFail = runSmokeCli(scriptPath, shimDir, ctx.universeRoot, 'fail', [
    'apps/desktop/electron-builder.config.cjs',
  ]);
  if (
    builderFail.status !== 2 ||
    builderFail.parsed.required !== true ||
    builderFail.parsed.ok !== false ||
    builderFail.parsed.skipped !== false ||
    builderFail.parsed.exitCode !== 2 ||
    builderFail.parsed.reason !== 'dist-win-failed'
  ) {
    return { ok: false, reason: 'dist:win failure not propagated', diff: builderFail.raw };
  }
  ctx.recorder.event('win_build_smoke.builder_fail', {
    ok: builderFail.parsed.ok,
    exitCode: builderFail.parsed.exitCode,
  });

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PREGATE-DESKTOP-WIN-BUILD-SMOKE',
    title: 'Installer changes require dist:win success while unrelated changes retain main behavior',
    run: runScene,
  },
];
