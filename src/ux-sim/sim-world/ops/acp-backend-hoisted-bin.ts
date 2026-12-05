import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ACP_LLM_BACKENDS, acpBackendInstalled } from '../../../llm/acp-llm/backends.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

function writeExec(filePath: string, mode = 0o755): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, '#!/bin/sh\nexit 0\n');
  chmodSync(filePath, mode);
}

function makeBackendTree(installDir: string): string {
  const backendFile = join(installDir, 'node_modules', 'elanous', 'src', 'llm', 'acp-llm', 'backends.ts');
  mkdirSync(dirname(backendFile), { recursive: true });
  writeFileSync(backendFile, '// installed package backends marker\n');
  return backendFile;
}

function symlinkChildrenExcept(srcDir: string, dstDir: string, skip: ReadonlySet<string>): void {
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir)) {
    if (skip.has(entry)) continue;
    symlinkSync(join(srcDir, entry), join(dstDir, entry));
  }
}

function buildRunnableInstalledElanous(
  repoRoot: string,
  installDir: string,
  options: { hoistedBin: boolean },
): string {
  const pkgDir = join(installDir, 'node_modules', 'elanous');
  const srcDir = join(pkgDir, 'src');
  const llmDir = join(srcDir, 'llm');
  const acpLlmDir = join(llmDir, 'acp-llm');
  const tuiClientDir = join(srcDir, 'tui-client');

  symlinkChildrenExcept(join(repoRoot, 'src'), srcDir, new Set(['llm', 'tui-client']));
  symlinkChildrenExcept(join(repoRoot, 'src', 'llm'), llmDir, new Set(['acp-llm']));
  symlinkChildrenExcept(join(repoRoot, 'src', 'llm', 'acp-llm'), acpLlmDir, new Set(['backends.ts']));
  copyFileSync(join(repoRoot, 'src', 'llm', 'acp-llm', 'backends.ts'), join(acpLlmDir, 'backends.ts'));
  symlinkChildrenExcept(join(repoRoot, 'src', 'tui-client'), tuiClientDir, new Set(['seat-model-converge.ts']));
  copyFileSync(join(repoRoot, 'src', 'tui-client', 'seat-model-converge.ts'), join(tuiClientDir, 'seat-model-converge.ts'));

  for (const name of ['package.json', 'graphs', 'catalog']) {
    symlinkSync(join(repoRoot, name), join(pkgDir, name));
  }

  const installNodeModules = join(installDir, 'node_modules');
  symlinkChildrenExcept(
    join(repoRoot, 'node_modules'),
    installNodeModules,
    new Set(['.bin', '@agentclientprotocol', 'elanous']),
  );
  mkdirSync(join(installNodeModules, '.bin'), { recursive: true });
  if (options.hoistedBin) {
    writeExec(join(installNodeModules, '.bin', 'claude-agent-acp'));
  }
  return pkgDir;
}

function runHqSeatSwitch(pkgDir: string, workDir: string, emptyHome: string): {
  status: number | null;
  stderr: string;
  outcome?: { kind: string; reason?: string; choice?: { id: string; family: string } };
  applied?: { provider: string; model: string } | null;
  view?: { state: string; observed?: { model?: string; provider?: string } };
} {
  const stateRoot = join(workDir, 'hq-state');
  const instanceRoot = join(workDir, 'hq-instance');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(instanceRoot, { recursive: true });

  const script = join(workDir, 'converge-seat.ts');
  writeFileSync(
    script,
    `
import { writeSeatModelDesired, readSeatModelView } from ${JSON.stringify(join(pkgDir, 'src/seat/seat-model-desired.ts'))};
import { convergeSeatModelForSession } from ${JSON.stringify(join(pkgDir, 'src/tui-client/seat-model-converge.ts'))};

const stateRoot = ${JSON.stringify(stateRoot)};
const instanceRoot = ${JSON.stringify(instanceRoot)};
const written = writeSeatModelDesired({ stateRoot, seat: 'OP', model: 'claude:opus', by: 'KING', reason: 'simkit hoisted bin check' });
if (!written.ok) throw new Error('writeSeatModelDesired failed: ' + written.message);

let applied: { provider: string; model: string } | null = null;
const outcome = await convergeSeatModelForSession('simkit-hq-seat-session', {
  seat: 'OP',
  stateRoot,
  instanceRoot,
  select: (_sid, sel) => { applied = sel; },
  current: () => ({ provider: 'openai-codex', model: 'initial-seat-model' }),
});
const view = readSeatModelView(stateRoot, 'OP');
console.log(JSON.stringify({ outcome, applied, view }));
`,
  );

  const res = spawnSync(process.execPath, [script], {
    env: { ...process.env, PATH: '/usr/bin:/bin', HOME: emptyHome },
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    return { status: res.status, stderr: res.stderr };
  }
  const lastLine = res.stdout.trim().split('\n').pop() ?? '{}';
  const parsed = JSON.parse(lastLine) as {
    outcome: { kind: string; reason?: string; choice?: { id: string; family: string } };
    applied: { provider: string; model: string } | null;
    view: { state: string; observed?: { model?: string; provider?: string } };
  };
  return { status: res.status, stderr: res.stderr, ...parsed };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ACP-BACKEND-HOISTED-BIN',
    title: 'installed build detects claude CLI in hoisted node_modules/.bin',
    async run(ctx: SimWorldScenarioContext) {
      const emptyHome = join(ctx.universeRoot, 'empty-home');
      mkdirSync(emptyHome, { recursive: true });
      const cleanEnv = { PATH: '/nonexistent', HOME: emptyHome };

      ctx.recorder.step('check-hoisted-bin-layout');
      const hoistedInstall = join(ctx.universeRoot, 'layout-hoisted', 'install');
      const hoistedBackend = makeBackendTree(hoistedInstall);
      writeExec(join(hoistedInstall, 'node_modules', '.bin', 'claude-agent-acp'));
      const hoistedOk = acpBackendInstalled(ACP_LLM_BACKENDS.claude, cleanEnv, { fromUrl: pathToFileURL(hoistedBackend) });

      ctx.recorder.step('check-non-hoisted-bin-layout');
      const nonHoistedInstall = join(ctx.universeRoot, 'layout-non-hoisted', 'install');
      const nonHoistedBackend = makeBackendTree(nonHoistedInstall);
      writeExec(join(nonHoistedInstall, 'node_modules', 'elanous', 'node_modules', '.bin', 'claude-agent-acp'));
      const nonHoistedOk = acpBackendInstalled(ACP_LLM_BACKENDS.claude, cleanEnv, { fromUrl: pathToFileURL(nonHoistedBackend) });

      ctx.recorder.step('check-npm-package-resolve-layout');
      const pkgResolveInstall = join(ctx.universeRoot, 'layout-pkg-resolve', 'install');
      const pkgResolveBackend = makeBackendTree(pkgResolveInstall);
      const acpPkgDir = join(pkgResolveInstall, 'node_modules', '@agentclientprotocol', 'claude-agent-acp');
      mkdirSync(acpPkgDir, { recursive: true });
      writeFileSync(
        join(acpPkgDir, 'package.json'),
        JSON.stringify({ name: '@agentclientprotocol/claude-agent-acp', version: '0.0.0', bin: { 'claude-agent-acp': 'dist/index.js' } }),
      );
      writeExec(join(acpPkgDir, 'dist', 'index.js'));
      const pkgResolveOk = acpBackendInstalled(ACP_LLM_BACKENDS.claude, cleanEnv, { fromUrl: pathToFileURL(pkgResolveBackend) });

      ctx.recorder.step('check-missing-bin-negative-control');
      const missingInstall = join(ctx.universeRoot, 'layout-missing', 'install');
      const missingBackend = makeBackendTree(missingInstall);
      const missingOk = acpBackendInstalled(ACP_LLM_BACKENDS.claude, cleanEnv, { fromUrl: pathToFileURL(missingBackend) });

      ctx.recorder.step('check-hq-seat-model-switch-hoisted');
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const hqHoistedDir = join(ctx.universeRoot, 'hq-hoisted');
      const hqHoistedPkg = buildRunnableInstalledElanous(repoRoot, join(hqHoistedDir, 'install'), { hoistedBin: true });
      const hoistedConverge = runHqSeatSwitch(hqHoistedPkg, hqHoistedDir, emptyHome);

      ctx.recorder.step('check-hq-seat-model-switch-missing');
      const hqMissingDir = join(ctx.universeRoot, 'hq-missing');
      const hqMissingPkg = buildRunnableInstalledElanous(repoRoot, join(hqMissingDir, 'install'), { hoistedBin: false });
      const missingConverge = runHqSeatSwitch(hqMissingPkg, hqMissingDir, emptyHome);

      const checks = [
        {
          name: 'hoisted-bin-detected',
          ok: hoistedOk === true,
          detail: { hoistedOk },
          reason: 'acpBackendInstalled did not detect claude-agent-acp in hoisted <install>/node_modules/.bin',
        },
        {
          name: 'non-hoisted-bin-detected',
          ok: nonHoistedOk === true,
          detail: { nonHoistedOk },
          reason: 'acpBackendInstalled did not detect claude-agent-acp in non-hoisted <pkg>/node_modules/.bin',
        },
        {
          name: 'npm-package-resolve-detected',
          ok: pkgResolveOk === true,
          detail: { pkgResolveOk },
          reason: 'acpBackendInstalled did not detect @agentclientprotocol/claude-agent-acp via require.resolve',
        },
        {
          name: 'missing-bin-rejected',
          ok: missingOk === false,
          detail: { missingOk },
          reason: 'acpBackendInstalled falsely reported installed when claude-agent-acp was absent',
        },
        {
          name: 'hq-seat-switch-claude-hoisted-applied',
          ok:
            hoistedConverge.status === 0 &&
            hoistedConverge.outcome?.kind === 'applied' &&
            hoistedConverge.outcome?.choice?.id === 'claude:opus' &&
            hoistedConverge.applied?.provider === 'auto' &&
            hoistedConverge.applied?.model === 'claude:opus' &&
            hoistedConverge.view?.state === 'converged' &&
            hoistedConverge.view?.observed?.model === 'claude:opus',
          detail: hoistedConverge,
          reason: 'HQ seat model switch to claude:opus failed or was falsely refused on hoisted installed build',
        },
        {
          name: 'hq-seat-switch-claude-missing-refused',
          ok:
            missingConverge.status === 0 &&
            missingConverge.outcome?.kind === 'refused' &&
            missingConverge.outcome?.reason === 'claude CLI is not installed on this host',
          detail: missingConverge,
          reason: 'HQ seat model switch did not emit expected refusal when claude-agent-acp was absent',
        },
      ];

      for (const check of checks) ctx.recorder.event('acp-backend-hoisted-bin.check', check);
      ctx.recorder.event('simkit.metric', {
        checks: checks.length,
        passed: checks.filter((c) => c.ok).length,
      });

      const failed = checks.find((check) => !check.ok);
      return failed
        ? { ok: false, reason: failed.reason, diff: `${failed.reason}: ${JSON.stringify(failed.detail)}` }
        : { ok: true };
    },
  },
];
