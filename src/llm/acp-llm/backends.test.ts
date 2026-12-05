import { afterEach, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ACP_LLM_BACKENDS,
  _resetAcpBackendInstalledCacheForTest,
  acpBackendInstalled,
} from './backends.js';

const temps: string[] = [];

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeExec(filePath: string, mode = 0o755): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, '#!/bin/sh\nexit 0\n');
  chmodSync(filePath, mode);
}

/** Fabricate `<install>/node_modules/elanous/src/llm/acp-llm/backends.ts` as a real directory tree. */
function makeInstalledPkgTree(installDir: string): string {
  const backendFile = join(installDir, 'node_modules', 'elanous', 'src', 'llm', 'acp-llm', 'backends.ts');
  mkdirSync(dirname(backendFile), { recursive: true });
  writeFileSync(backendFile, '// installed backends placeholder\n');
  return backendFile;
}

function symlinkChildrenExcept(srcDir: string, dstDir: string, skip: ReadonlySet<string>): void {
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir)) {
    if (skip.has(entry)) continue;
    symlinkSync(join(srcDir, entry), join(dstDir, entry));
  }
}

/** Build a runnable `<install>/node_modules/elanous` install where `backends.ts` is a real file copy (not symlinked to the repo). */
function buildRunnableInstalledElanous(installDir: string, options: { hoistedBin: boolean; hoistedPkg: boolean }): string {
  const repoRoot = resolve(import.meta.dir, '../../..');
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

  if (options.hoistedPkg) {
    symlinkSync(
      join(repoRoot, 'node_modules', '@agentclientprotocol'),
      join(installNodeModules, '@agentclientprotocol'),
    );
  }
  mkdirSync(join(installNodeModules, '.bin'), { recursive: true });
  if (options.hoistedBin) {
    writeExec(join(installNodeModules, '.bin', 'claude-agent-acp'));
  }

  return pkgDir;
}

afterEach(() => {
  _resetAcpBackendInstalledCacheForTest();
  while (temps.length > 0) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('acpBackendInstalled', () => {
  it('detects claude CLI in hoisted <install>/node_modules/.bin', () => {
    const root = makeTemp('acp-hoisted-');
    const installDir = join(root, 'install');
    const backendFile = makeInstalledPkgTree(installDir);
    writeExec(join(installDir, 'node_modules', '.bin', 'claude-agent-acp'));

    const ok = acpBackendInstalled(
      ACP_LLM_BACKENDS.claude,
      { PATH: '/nonexistent', HOME: join(root, 'empty-home') },
      { fromUrl: pathToFileURL(backendFile) },
    );
    expect(ok).toBe(true);
  });

  it('detects claude CLI in non-hoisted <pkg>/node_modules/.bin', () => {
    const root = makeTemp('acp-nonhoisted-');
    const installDir = join(root, 'install');
    const backendFile = makeInstalledPkgTree(installDir);
    const pkgDir = join(installDir, 'node_modules', 'elanous');
    writeExec(join(pkgDir, 'node_modules', '.bin', 'claude-agent-acp'));

    const ok = acpBackendInstalled(
      ACP_LLM_BACKENDS.claude,
      { PATH: '/nonexistent', HOME: join(root, 'empty-home') },
      { fromUrl: pathToFileURL(backendFile) },
    );
    expect(ok).toBe(true);
  });

  it('detects claude CLI via require.resolve on @agentclientprotocol/claude-agent-acp even without .bin', () => {
    const root = makeTemp('acp-pkg-resolve-');
    const installDir = join(root, 'install');
    const backendFile = makeInstalledPkgTree(installDir);
    const acpPkgDir = join(installDir, 'node_modules', '@agentclientprotocol', 'claude-agent-acp');
    mkdirSync(acpPkgDir, { recursive: true });
    writeFileSync(
      join(acpPkgDir, 'package.json'),
      JSON.stringify({ name: '@agentclientprotocol/claude-agent-acp', version: '0.0.0', bin: { 'claude-agent-acp': 'dist/index.js' } }),
    );
    writeExec(join(acpPkgDir, 'dist', 'index.js'));

    const ok = acpBackendInstalled(
      ACP_LLM_BACKENDS.claude,
      { PATH: '/nonexistent', HOME: join(root, 'empty-home') },
      { fromUrl: pathToFileURL(backendFile) },
    );
    expect(ok).toBe(true);
  });

  it('returns false when CLI is absent from PATH, extra, .bin, and npmPackage', () => {
    const root = makeTemp('acp-missing-');
    const installDir = join(root, 'install');
    const backendFile = makeInstalledPkgTree(installDir);

    const ok = acpBackendInstalled(
      ACP_LLM_BACKENDS.claude,
      { PATH: '/nonexistent', HOME: join(root, 'empty-home') },
      { fromUrl: pathToFileURL(backendFile) },
    );
    expect(ok).toBe(false);
  });

  it('returns false when hoisted binary exists without execute permissions', () => {
    const root = makeTemp('acp-nonexec-');
    const installDir = join(root, 'install');
    const backendFile = makeInstalledPkgTree(installDir);
    writeExec(join(installDir, 'node_modules', '.bin', 'claude-agent-acp'), 0o644);

    const ok = acpBackendInstalled(
      ACP_LLM_BACKENDS.claude,
      { PATH: '/nonexistent', HOME: join(root, 'empty-home') },
      { fromUrl: pathToFileURL(backendFile) },
    );
    expect(ok).toBe(false);
  });

  it('separates cache entries by bin.command for the same profile id', () => {
    const root = makeTemp('acp-cache-key-');
    const pathDir = join(root, 'bin');
    writeExec(join(pathDir, 'claude-agent-acp'));

    const prevPath = process.env.PATH;
    const prevHome = process.env.HOME;
    try {
      process.env.PATH = pathDir;
      process.env.HOME = join(root, 'empty-home');
      // First query for `claude` usage CLI (not present) must not poison `claude-agent-acp`.
      const usageProfile = { ...ACP_LLM_BACKENDS.claude, bin: { command: 'claude', extra: [] } };
      expect(acpBackendInstalled(usageProfile)).toBe(false);
      expect(acpBackendInstalled(ACP_LLM_BACKENDS.claude)).toBe(true);
    } finally {
      process.env.PATH = prevPath;
      process.env.HOME = prevHome;
    }
  });
});

describe('HQ seat model switch to claude on hoisted installed build', () => {
  it('converges seat model to claude:opus via real defaultPreflight when bin is hoisted', () => {
    const root = makeTemp('acp-hq-seat-');
    const installDir = join(root, 'hoisted-install');
    const pkgDir = buildRunnableInstalledElanous(installDir, { hoistedBin: true, hoistedPkg: false });
    const stateRoot = join(root, 'hq-state');
    const instanceRoot = join(root, 'hq-instance');
    const emptyHome = join(root, 'empty-home');
    mkdirSync(stateRoot, { recursive: true });
    mkdirSync(instanceRoot, { recursive: true });
    mkdirSync(emptyHome, { recursive: true });

    const script = join(root, 'run-converge.ts');
    writeFileSync(
      script,
      `
import { writeSeatModelDesired, readSeatModelView } from ${JSON.stringify(join(pkgDir, 'src/seat/seat-model-desired.ts'))};
import { convergeSeatModelForSession } from ${JSON.stringify(join(pkgDir, 'src/tui-client/seat-model-converge.ts'))};

const stateRoot = ${JSON.stringify(stateRoot)};
const instanceRoot = ${JSON.stringify(instanceRoot)};
const writeRes = writeSeatModelDesired({ stateRoot, seat: 'OP', model: 'claude:opus', by: 'KING', reason: 'test hoisted claude' });
if (!writeRes.ok) throw new Error('write failed: ' + writeRes.message);

let applied: { provider: string; model: string } | null = null;
const outcome = await convergeSeatModelForSession('session-hq-test', {
  seat: 'OP',
  stateRoot,
  instanceRoot,
  select: (_sid, sel) => { applied = sel; },
  current: () => ({ provider: 'openai-codex', model: 'gpt-6.1-terra' }),
});
const view = readSeatModelView(stateRoot, 'OP');
console.log(JSON.stringify({ outcome, applied, view }));
`,
    );

    const res = spawnSync(process.execPath, [script], {
      env: { ...process.env, PATH: '/usr/bin:/bin', HOME: emptyHome },
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout.trim().split('\n').pop() ?? '{}');
    expect(parsed.outcome.kind).toBe('applied');
    expect(parsed.outcome.choice.id).toBe('claude:opus');
    expect(parsed.applied).toEqual({ provider: 'auto', model: 'claude:opus' });
    expect(parsed.view.state).toBe('converged');
    expect(parsed.view.observed.model).toBe('claude:opus');
  });

  it('refuses seat model switch with exact message when hoisted bin is absent', () => {
    const root = makeTemp('acp-hq-seat-missing-');
    const installDir = join(root, 'missing-install');
    const pkgDir = buildRunnableInstalledElanous(installDir, { hoistedBin: false, hoistedPkg: false });
    const stateRoot = join(root, 'hq-state');
    const instanceRoot = join(root, 'hq-instance');
    const emptyHome = join(root, 'empty-home');
    mkdirSync(stateRoot, { recursive: true });
    mkdirSync(instanceRoot, { recursive: true });
    mkdirSync(emptyHome, { recursive: true });

    const script = join(root, 'run-converge-missing.ts');
    writeFileSync(
      script,
      `
import { writeSeatModelDesired } from ${JSON.stringify(join(pkgDir, 'src/seat/seat-model-desired.ts'))};
import { convergeSeatModelForSession } from ${JSON.stringify(join(pkgDir, 'src/tui-client/seat-model-converge.ts'))};

const stateRoot = ${JSON.stringify(stateRoot)};
const instanceRoot = ${JSON.stringify(instanceRoot)};
writeSeatModelDesired({ stateRoot, seat: 'OP', model: 'claude:opus', by: 'KING' });
const outcome = await convergeSeatModelForSession('session-hq-missing', {
  seat: 'OP',
  stateRoot,
  instanceRoot,
  select: () => {},
  current: () => ({ provider: 'openai-codex', model: 'gpt-6.1-terra' }),
});
console.log(JSON.stringify({ outcome }));
`,
    );

    const res = spawnSync(process.execPath, [script], {
      env: { ...process.env, PATH: '/usr/bin:/bin', HOME: emptyHome },
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout.trim().split('\n').pop() ?? '{}');
    expect(parsed.outcome.kind).toBe('refused');
    expect(parsed.outcome.reason).toBe('claude CLI is not installed on this host');
  });
});
