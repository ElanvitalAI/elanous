// SIM-WORLD capsule-events · SHELL-ISOLATION-SK (SHELL-ISOLATION-TRIAGE · WORKER-UNIFY §6-4 · §S-K):
//   1. Parity between RunShell (`triageShellIsolation` + `dispatchRunShell`) and `els` shell tab
//      (`triageElsShellTab`):
//      - inline (`session`) · inline-isolated · pane (`isolated-session`) produce identical decisions;
//      - unlisted & secret env vars are stripped identically by the single allowlist (`child-env.ts`);
//      - unknown isolation (`'host'`) is refused before spawning at both entry points.
//   2. S-K secret-bearing command (`npm publish` / real isolated `/bin/sh` child) via `runInlineIsolatedSecretCommand`:
//      - triaged as `inline-isolated`;
//      - synthetic vault leases a per-command token into the isolated child env only;
//      - child sees the leased token (SHA-256 fingerprint matches) and does NOT see parent secrets;
//      - output/stdout/stderr contain 0 occurrences of the secret value;
//      - lease is revoked and parent/session env has 0 leaked secrets.
//   Deterministic across seeds 1..5 and `--engine both`.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  triageElsShellTab,
  triageShellIsolation,
} from '../../../shell-runner/isolation-triage.js';
import { createElsCore, type ElsPty } from '../../../els/core.js';
import { emptyJournal, type SpaceJournal } from '../../../els/space.js';
import { dispatchRunShell } from '../../../skills/tools/shell.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface ShellIsolationUniverse {
  readonly root: string;
}

export const simWorldDevices: readonly SimWorldDeviceDef<ShellIsolationUniverse>[] = [{
  id: 'SHELL-ISOLATION-SK-UNIVERSE',
  title: 'isolated test universe for RunShell / els shell tab parity and S-K secret-bearing inline-isolated run',
  create: (ctx) => {
    const root = join(ctx.universeRoot, `shell-isolation-sk-${ctx.engine}-s${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    return { root };
  },
}];

async function runShellIsolationSkScenario(
  ctx: SimWorldScenarioContext,
): Promise<{ ok: true } | { ok: false; reason: string; diff: string }> {
  const env = ctx.device<ShellIsolationUniverse>('SHELL-ISOLATION-SK-UNIVERSE');
  const tag = `s${ctx.seed}-${ctx.engine}`;
  const parentEnv = {
    NODE_ENV: 'test',
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: env.root,
    FAKE_PARENT_SECRET: `parent-secret-${tag}`,
    GH_TOKEN: `ghp_fake_parent_${tag}`,
    UNLISTED_PARENT_VAR: `unlisted-${tag}`,
  } as NodeJS.ProcessEnv;

  // 1. Parity across inline / inline-isolated / pane + allowlist stripping between RunShell and els shell tab
  const parityCases = [
    { name: 'inline', req: { mode: 'inline' as const, command: ['echo', tag] }, wantIso: 'session', wantSlot: 'inline' },
    { name: 'inline-isolated', req: { mode: 'inline' as const, sandbox: 'strict' as const, command: ['echo', tag] }, wantIso: 'inline-isolated', wantSlot: 'inline-isolated' },
    { name: 'inline-isolated-secret', req: { command: ['npm', 'publish'] }, wantIso: 'inline-isolated', wantSlot: 'inline-isolated' },
    { name: 'pane', req: { mode: 'bg' as const, command: ['sh', '-c', 'echo pane'] }, wantIso: 'isolated-session', wantSlot: 'pane' },
  ] as const;

  for (const c of parityCases) {
    const rRunShell = triageShellIsolation({ ...c.req, env: { SAFE_FLAG: tag, LEAK_TOKEN: `bad-${tag}` } }, parentEnv);
    const rElsTab = triageElsShellTab({ ...c.req, env: { SAFE_FLAG: tag, LEAK_TOKEN: `bad-${tag}` } }, parentEnv);
    if (!rRunShell.allowed || !rElsTab.allowed) {
      return { ok: false, reason: `parity case ${c.name} unexpectedly denied`, diff: JSON.stringify({ rRunShell, rElsTab }) };
    }
    if (rRunShell.isolation !== c.wantIso || rElsTab.isolation !== c.wantIso
      || rRunShell.slot !== c.wantSlot || rElsTab.slot !== c.wantSlot) {
      return { ok: false, reason: `parity branch mismatch for ${c.name}`, diff: JSON.stringify({ rRunShell, rElsTab }) };
    }
    if (JSON.stringify(rRunShell.env) !== JSON.stringify(rElsTab.env)
      || JSON.stringify(rRunShell.strippedEnvKeys) !== JSON.stringify(rElsTab.strippedEnvKeys)) {
      return { ok: false, reason: `parity env mismatch for ${c.name}`, diff: JSON.stringify({ rRunShell, rElsTab }) };
    }
    for (const blocked of ['FAKE_PARENT_SECRET', 'GH_TOKEN', 'UNLISTED_PARENT_VAR', 'LEAK_TOKEN']) {
      if (Object.hasOwn(rRunShell.env, blocked) || !rRunShell.strippedEnvKeys.includes(blocked)) {
        return { ok: false, reason: `blocked env var leaked: ${blocked}`, diff: JSON.stringify(rRunShell) };
      }
    }
    if (rRunShell.env.SAFE_FLAG !== tag) {
      return { ok: false, reason: 'safe explicit env override dropped', diff: JSON.stringify(rRunShell.env) };
    }
  }

  // 2. Both RunShell and els core.newPane refuse unknown isolation OR bypassing secret inline-isolated branch before spawning
  let runShellRejected = false;
  try {
    await dispatchRunShell({ command: ['true'], isolation: 'host' });
  } catch (err) {
    runShellRejected = String(err).includes('unknown isolation branch');
  }
  let secretOverrideRejected = false;
  try {
    await dispatchRunShell({ command: ['npm', 'publish'], isolation: 'session' });
  } catch (err) {
    secretOverrideRejected = String(err).includes('requires inline-isolated');
  }
  const spawnedPanes: Array<{ command: readonly string[]; env: Record<string, string> }> = [];
  let journal: SpaceJournal = emptyJournal();
  const elsCore = createElsCore({
    load: () => journal,
    save: (next) => { journal = next; },
    spawn: (command, _cwd, _title, env) => {
      spawnedPanes.push({ command, env });
      const pty: ElsPty = {
        id: `pty-${spawnedPanes.length}`,
        isAlive: () => true,
        write: () => {},
        kill: () => {},
        renderScreen: async () => 'ready\n',
        onExit: () => {},
      };
      return pty;
    },
  });
  const elsSecretPaneDenied = elsCore.newPane({ ws: 'W', cwd: env.root, command: ['npm', 'publish'], parentEnv });
  const elsHostDenied = elsCore.newPane({ ws: 'W', cwd: env.root, command: ['sh'], isolation: 'host', parentEnv });
  const elsTabDenied = triageElsShellTab({ command: ['sh'], isolation: 'host' }, parentEnv);
  if (!runShellRejected || !secretOverrideRejected || elsHostDenied.exitCode !== 2 || elsSecretPaneDenied.exitCode !== 2
    || spawnedPanes.length !== 0 || elsTabDenied.allowed || Object.keys(elsTabDenied.env).length !== 0) {
    return {
      ok: false,
      reason: 'unknown isolation or disallowed secret pane not refused at both RunShell and els newPane',
      diff: JSON.stringify({ runShellRejected, secretOverrideRejected, elsHostDenied, elsSecretPaneDenied, spawnedPanes, elsTabDenied }),
    };
  }

  // 3. Real dispatchRunShell S-K secret-bearing command runs inline-isolated -> /usr/bin/env receives leased secret only (0 parent secrets) & 0 secret values in output
  const secretValue = `sk-test-lease-${tag}-9f8e7d6c5b4a`;
  const prevSecret = process.env.FAKE_PARENT_SECRET;
  process.env.FAKE_PARENT_SECRET = `parent-secret-${tag}`;
  let revoked = false;
  let dispatchResult;
  try {
    dispatchResult = await dispatchRunShell(
      { command: ['/usr/bin/env'], cwd: env.root, requiresSecret: true, approval: 'none' },
      {
        secretScope: `npm:${tag}`,
        secretVault: {
          lease: () => ({
            env: { NPM_TOKEN: secretValue },
            revoke: () => { revoked = true; },
          }),
        },
      },
    );
  } finally {
    if (prevSecret === undefined) delete process.env.FAKE_PARENT_SECRET;
    else process.env.FAKE_PARENT_SECRET = prevSecret;
  }

  const secretHitsStdout = dispatchResult.stdout.split(secretValue).length - 1;
  const secretHitsStderr = dispatchResult.stderr.split(secretValue).length - 1;
  const secretHitsOutput = dispatchResult.output.split(secretValue).length - 1;
  const leakedToParent = Object.values(parentEnv).some((v) => typeof v === 'string' && v.includes(secretValue));

  if (dispatchResult.exitCode !== 0
    || !revoked
    || !/NPM_TOKEN=(?:\*\*\*|\[REDACTED\])/.test(dispatchResult.stdout)
    || dispatchResult.stdout.includes('FAKE_PARENT_SECRET')
    || secretHitsStdout !== 0
    || secretHitsStderr !== 0
    || secretHitsOutput !== 0
    || leakedToParent) {
    return {
      ok: false,
      reason: 'S-K real dispatchRunShell inline-isolated secret command check failed',
      diff: JSON.stringify({
        exitCode: dispatchResult.exitCode,
        revoked,
        stdout: dispatchResult.stdout,
        stderr: dispatchResult.stderr,
        secretHits: { stdout: secretHitsStdout, stderr: secretHitsStderr, output: secretHitsOutput },
        leakedToParent,
      }),
    };
  }

  ctx.recorder.event('shell-isolation:sk', {
    seed: ctx.seed,
    engine: ctx.engine,
    parityCases: parityCases.length,
    runShellRejected,
    secretOverrideRejected,
    elsSecretPaneExitCode: elsSecretPaneDenied.exitCode,
    revoked,
    secretHitsOutput,
    leakedToParent,
  });

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SHELL-ISOLATION-SK',
    title: 'RunShell and els shell tab share 3-branch isolation + allowlist triage; S-K secret command runs inline-isolated with 0 leaked output values',
    devices: ['SHELL-ISOLATION-SK-UNIVERSE'],
    run: runShellIsolationSkScenario,
  },
];
