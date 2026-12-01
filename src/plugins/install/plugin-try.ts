// PLUGIN-FIRST-RUN (0.4.9 P1):
// Guided 3-step plugin first-run experience (`eln plugin try <id>`):
//   1. Verify the plugin in an isolated simulation sandbox
//   2. Install the plugin into the isolated sandbox via existing `installPlugin`
//   3. Confirm live trigger readiness in the isolated sandbox
// All user-facing text is plain English with zero internal jargon.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { listTriggers, openTriggerRegistry } from '../../loops/trigger-registry.js';
import { getTestStateRoot } from '../../nexus/paths.js';
import { installPlugin, listInstalledPlugins, removePlugin } from './plugin-install.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const DEFAULT_SNAPSHOT_WIDTH = 78; // 출처: standard 80-column terminal snapshot width minus margin

export interface PluginTryStep {
  readonly step: 1 | 2 | 3;
  readonly label: string;
  readonly status: 'pass' | 'fail' | 'skipped';
  readonly detail: string;
}

export interface PluginTryResult {
  readonly ok: boolean;
  readonly pluginId: string;
  readonly pluginVersion: string | null;
  readonly sandboxDir: string;
  readonly elapsedMs: number;
  readonly triggerStage: string | null;
  readonly steps: readonly PluginTryStep[];
  readonly error?: string;
}

export interface PluginTryOptions {
  /** Optional isolated state root (defaults to active test root or a fresh temp sandbox). */
  readonly stateRoot?: string;
  /** Optional repository root override for bundled plugins. */
  readonly repoRoot?: string;
  /** Deterministic simulation seed. */
  readonly seed?: number;
}

function resolvePluginSource(spec: string, repoRoot: string): { id: string; sourcePath: string } | null {
  const trimmed = spec.trim();
  if (!trimmed) return null;
  if (existsSync(trimmed)) {
    const id = trimmed.replace(/\/+$/, '').split('/').pop() ?? trimmed;
    return { id, sourcePath: resolve(trimmed) };
  }
  const bundled = join(repoRoot, 'plugins', trimmed);
  if (existsSync(bundled)) return { id: trimmed, sourcePath: bundled };
  return null;
}

async function verifyPluginInEphemeralSandbox(
  sourcePath: string,
  repoRoot: string,
): Promise<{ ok: boolean; reason?: string }> {
  const simDir = mkdtempSync(join(tmpdir(), 'elanous-plugin-sim-'));
  try {
    mkdirSync(simDir, { recursive: true });
    writeFileSync(join(simDir, 'config.json'), '{}\n', 'utf8');
    const beforeCount = listInstalledPlugins(simDir).length;
    if (beforeCount !== 0) return { ok: false, reason: 'simulation sandbox was not empty' };

    const installed = await installPlugin(sourcePath, { root: simDir, yes: true, cwd: repoRoot, admissionIndexUnits: [] });
    const db = openTriggerRegistry(simDir);
    let stageAfterInstall: string | null = null;
    try {
      stageAfterInstall = listTriggers(db).find((r) => r.graphId === installed.name)?.stage ?? null;
    } finally {
      db.close();
    }
    if (stageAfterInstall !== 'live') {
      return { ok: false, reason: `simulation trigger stage was ${stageAfterInstall ?? 'none'}, expected live` };
    }

    const removed = removePlugin(installed.name, simDir);
    if (removed === 0) return { ok: false, reason: 'simulation cleanup could not remove plugin' };

    const db2 = openTriggerRegistry(simDir);
    let stageAfterRemove: string | null = null;
    try {
      stageAfterRemove = listTriggers(db2).find((r) => r.graphId === installed.name)?.stage ?? null;
    } finally {
      db2.close();
    }
    if (stageAfterRemove !== 'retired') {
      return { ok: false, reason: `simulation remove left stage ${stageAfterRemove ?? 'none'}, expected retired` };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    rmSync(simDir, { recursive: true, force: true });
  }
}

/**
 * Composes existing simulation, plugin install, and trigger registry inspection
 * into one safe, isolated 3-step first-run flow.
 */
export async function tryPluginFirstRun(
  spec: string,
  opts: PluginTryOptions = {},
): Promise<PluginTryResult> {
  const startedAt = Date.now();
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const resolved = resolvePluginSource(spec, repoRoot);

  const existingTestRoot = opts.stateRoot ?? getTestStateRoot();
  const sandboxDir = existingTestRoot
    ? resolve(existingTestRoot)
    : mkdtempSync(join(tmpdir(), 'elanous-plugin-try-'));
  mkdirSync(sandboxDir, { recursive: true });
  const configPath = join(sandboxDir, 'config.json');
  if (!existsSync(configPath)) writeFileSync(configPath, '{}\n', 'utf8');

  if (!resolved) {
    return {
      ok: false,
      pluginId: spec.trim() || 'unknown',
      pluginVersion: null,
      sandboxDir,
      elapsedMs: Date.now() - startedAt,
      triggerStage: null,
      steps: [
        {
          step: 1,
          label: 'Simulate',
          status: 'fail',
          detail: `Plugin "${spec}" was not found. Try "guardian" or pass a valid plugin directory.`,
        },
        { step: 2, label: 'Install', status: 'skipped', detail: 'Skipped because plugin was not found.' },
        { step: 3, label: 'Enable live mode', status: 'skipped', detail: 'Skipped because installation did not run.' },
      ],
      error: `Plugin "${spec}" not found.`,
    };
  }

  const steps: PluginTryStep[] = [];

  // Step 1: Verify full install -> live -> retire lifecycle in an ephemeral simulation sandbox
  const simCheck = await verifyPluginInEphemeralSandbox(resolved.sourcePath, repoRoot);
  if (!simCheck.ok) {
    steps.push({
      step: 1,
      label: 'Simulate',
      status: 'fail',
      detail: `Simulation check failed for "${resolved.id}": ${simCheck.reason ?? 'unknown error'}.`,
    });
    steps.push({ step: 2, label: 'Install', status: 'skipped', detail: 'Skipped because simulation failed.' });
    steps.push({ step: 3, label: 'Enable live mode', status: 'skipped', detail: 'Skipped because simulation failed.' });
    return {
      ok: false,
      pluginId: resolved.id,
      pluginVersion: null,
      sandboxDir,
      elapsedMs: Date.now() - startedAt,
      triggerStage: null,
      steps,
      error: simCheck.reason ?? 'Simulation check failed.',
    };
  }
  steps.push({
    step: 1,
    label: 'Simulate',
    status: 'pass',
    detail: `Verified "${resolved.id}" in an isolated simulation sandbox (PASS).`,
  });

  // Step 2: Install into isolated sandbox
  let installedName = resolved.id;
  let installedVersion: string | null = null;
  try {
    const installed = await installPlugin(resolved.sourcePath, {
      root: sandboxDir,
      yes: true,
      cwd: repoRoot,
      admissionIndexUnits: [],
    });
    installedName = installed.name;
    installedVersion = installed.version;
    steps.push({
      step: 2,
      label: 'Install',
      status: 'pass',
      detail: `Installed ${installed.name}@${installed.version} into the isolated sandbox.`,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    steps.push({
      step: 2,
      label: 'Install',
      status: 'fail',
      detail: `Installation failed: ${msg}`,
    });
    steps.push({ step: 3, label: 'Enable live mode', status: 'skipped', detail: 'Skipped because installation failed.' });
    return {
      ok: false,
      pluginId: resolved.id,
      pluginVersion: null,
      sandboxDir,
      elapsedMs: Date.now() - startedAt,
      triggerStage: null,
      steps,
      error: msg,
    };
  }

  // Step 3: Confirm live trigger readiness in the isolated sandbox
  let triggerStage: string | null = null;
  const db = openTriggerRegistry(sandboxDir);
  try {
    const row = listTriggers(db).find((r) => r.graphId === installedName) ?? null;
    triggerStage = row?.stage ?? null;
  } finally {
    db.close();
  }

  const liveReady = triggerStage === 'live';
  steps.push({
    step: 3,
    label: 'Enable live mode',
    status: liveReady ? 'pass' : 'fail',
    detail: liveReady
      ? `Agent "${installedName}" is registered and live inside the isolated sandbox.`
      : `Agent "${installedName}" trigger is not live yet (stage: ${triggerStage ?? 'none'}).`,
  });

  return {
    ok: liveReady,
    pluginId: installedName,
    pluginVersion: installedVersion,
    sandboxDir,
    elapsedMs: Date.now() - startedAt,
    triggerStage,
    steps,
    ...(liveReady ? {} : { error: `Trigger stage is ${triggerStage ?? 'none'}, expected live.` }),
  };
}

/** Render plain-English user-facing 3-step output with zero internal jargon. */
export function formatPluginTryReport(result: PluginTryResult): string {
  const seconds = (result.elapsedMs / 1000).toFixed(1);
  const lines: string[] = [
    `Try plugin: ${result.pluginId}${result.pluginVersion ? `@${result.pluginVersion}` : ''}`,
    `Sandbox: ${result.sandboxDir}`,
    '',
  ];
  for (const s of result.steps) {
    const badge = s.status === 'pass' ? '[PASS]' : s.status === 'fail' ? '[FAIL]' : '[SKIP]';
    lines.push(`Step ${s.step}/3 ${badge} ${s.label}: ${s.detail}`);
  }
  lines.push('');
  if (result.ok) {
    lines.push(`Status: Ready & live in isolated sandbox (${seconds}s).`);
    lines.push('Your main workspace was not modified.');
    lines.push(`Next: run "elanous plugin add plugins/${result.pluginId}" when ready to install into your workspace.`);
  } else {
    lines.push(`Status: Stopped (${seconds}s) — ${result.error ?? 'see step details above.'}`);
  }
  return lines.join('\n');
}

/** Capture a fixed-width terminal snapshot of the first-run walkthrough for verification. */
export function capturePluginTrySnapshot(result: PluginTryResult, width?: number): string {
  const cols = width ?? DEFAULT_SNAPSHOT_WIDTH;
  const border = '+'.padEnd(cols - 1, '-') + '+';
  const rawLines = formatPluginTryReport(result).split('\n');
  const wrapped: string[] = [border];
  const inner = cols - 4;
  for (const line of rawLines) {
    if (line.length <= inner) {
      wrapped.push(`| ${line.padEnd(inner)} |`);
    } else {
      for (let i = 0; i < line.length; i += inner) {
        wrapped.push(`| ${line.slice(i, i + inner).padEnd(inner)} |`);
      }
    }
  }
  wrapped.push(border);
  return wrapped.join('\n');
}
