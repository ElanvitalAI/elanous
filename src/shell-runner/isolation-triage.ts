/**
 * Shell isolation triage (WORKER-UNIFY §6-4 SHELL-ISOLATION-TRIAGE; WORKER-CONTRACT §5 `isolation`).
 * Pure decider: no I/O, no process state read. It classifies a shell request into one of the three
 * contract isolation branches and filters the child environment through the default-deny allowlist
 * in `child-env.ts` (the single allowlist; this module adds no second list).
 * Both `RunShell` (`src/skills/tools/shell.ts`) and `els` shell tabs (`src/els/core.ts`) route
 * through this single decider so both entry points produce the exact same decision.
 */
import { redactSecretText } from '../debug/log.js';
import { shellChildEnv } from './child-env.js';

export type ShellIsolation = 'inline-isolated' | 'isolated-session' | 'session';

export type ShellIsolationSlot = 'inline' | 'inline-isolated' | 'pane';

export const SHELL_ISOLATIONS: readonly ShellIsolation[] = ['inline-isolated', 'isolated-session', 'session'];

export function shellIsolationSlot(isolation: ShellIsolation): ShellIsolationSlot {
  if (isolation === 'inline-isolated') return 'inline-isolated';
  if (isolation === 'isolated-session') return 'pane';
  return 'inline';
}

export interface ShellIsolationRequest {
  /** Optional argv command for secret-bearing command detection (S-K). */
  command?: readonly string[];
  mode?: 'inline' | 'bg';
  sandbox?: 'off' | 'auto' | 'strict';
  network?: 'inherit' | 'off';
  /** Explicit branch asked for by the caller; anything outside the three branches is refused. */
  isolation?: unknown;
  /** Explicit non-secret env overrides. */
  env?: Record<string, string>;
  /** Explicit flag indicating the command carries a leased secret (WORKER-UNIFY §S-K). */
  requiresSecret?: boolean;
}

export type ShellIsolationTriage =
  | { allowed: true; isolation: ShellIsolation; slot: ShellIsolationSlot; reason: string; env: Record<string, string>; strippedEnvKeys: string[] }
  | { allowed: false; isolation: null; slot: null; reason: string; env: Record<string, string>; strippedEnvKeys: string[] };

const SECRET_COMMAND_PAIRS: readonly (readonly [string, string])[] = [
  ['npm', 'publish'],
  ['bun', 'publish'],
  ['pnpm', 'publish'],
  ['yarn', 'publish'],
  ['cargo', 'publish'],
  ['twine', 'upload'],
  ['docker', 'login'],
];

const SECRET_FLAG_RE = /^--(?:token|secret|password|api[-_]?key|auth[-_]?token)(?:=|$)/i;

/** Detect secret-bearing commands that must run in `inline-isolated` (WORKER-UNIFY §S-K). */
export function commandRequiresSecretIsolation(command: readonly string[]): boolean {
  if (!command.length) return false;
  const head = command[0]!.split('/').pop()?.toLowerCase() ?? '';
  const sub = command[1]?.toLowerCase() ?? '';
  const sub2 = command[2]?.toLowerCase() ?? '';
  if (SECRET_COMMAND_PAIRS.some(([a, b]) => head === a && sub === b)) return true;
  if (head === 'gh' && ((sub === 'release' && sub2 === 'create') || (sub === 'auth' && sub2 === 'login'))) return true;
  return command.some((arg) => SECRET_FLAG_RE.test(arg));
}

function inferBranch(req: ShellIsolationRequest): { isolation: ShellIsolation; reason: string } {
  if (req.requiresSecret === true || (req.command && commandRequiresSecretIsolation(req.command))) {
    return { isolation: 'inline-isolated', reason: 'secret-bearing command runs in inline-isolated with single-command leased env' };
  }
  if (req.mode === 'bg') return { isolation: 'isolated-session', reason: 'bg mode runs detached from the caller session' };
  if (req.sandbox === 'strict' || req.network === 'off') {
    return { isolation: 'inline-isolated', reason: 'strict sandbox or network off isolates inside the same process' };
  }
  return { isolation: 'session', reason: 'inline run in the caller session' };
}

export function triageShellIsolation(req: ShellIsolationRequest, parentEnv: NodeJS.ProcessEnv): ShellIsolationTriage {
  const env = shellChildEnv(parentEnv, req.env ?? {});
  const kept = new Set(Object.keys(env));
  const strippedEnvKeys = [...new Set([...Object.keys(parentEnv), ...Object.keys(req.env ?? {})])].filter(k => !kept.has(k)).sort();
  const requiresSecretIsolation =
    req.requiresSecret === true || (req.command !== undefined && commandRequiresSecretIsolation(req.command));
  if (req.isolation !== undefined) {
    if (typeof req.isolation !== 'string' || !(SHELL_ISOLATIONS as readonly string[]).includes(req.isolation)) {
      return { allowed: false, isolation: null, slot: null, reason: 'unknown isolation branch (default deny)', env: {}, strippedEnvKeys };
    }
    const isolation = req.isolation as ShellIsolation;
    if (requiresSecretIsolation && isolation !== 'inline-isolated') {
      return {
        allowed: false,
        isolation: null,
        slot: null,
        reason: `secret-bearing command requires inline-isolated (cannot override with ${isolation})`,
        env: {},
        strippedEnvKeys,
      };
    }
    return { allowed: true, isolation, slot: shellIsolationSlot(isolation), reason: 'explicit branch', env, strippedEnvKeys };
  }
  const inferred = inferBranch(req);
  return { allowed: true, ...inferred, slot: shellIsolationSlot(inferred.isolation), env, strippedEnvKeys };
}

/** Shared entry point for `els` shell tabs — delegates to the exact same `triageShellIsolation` decider as `RunShell`. */
export function triageElsShellTab(
  req: ShellIsolationRequest,
  parentEnv: NodeJS.ProcessEnv = process.env,
): ShellIsolationTriage {
  return triageShellIsolation(req, parentEnv);
}

export interface SecretLeaseHandle {
  readonly env: Readonly<Record<string, string>>;
  revoke(): void;
}

export interface SecretLeaseVault {
  lease(scope: string): SecretLeaseHandle;
}

export interface InlineIsolatedExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface InlineIsolatedSecretRunInput {
  readonly command: readonly string[];
  readonly scope: string;
  readonly parentEnv: NodeJS.ProcessEnv;
  readonly vault: SecretLeaseVault;
  readonly env?: Record<string, string>;
  readonly sandbox?: 'off' | 'auto' | 'strict';
  readonly network?: 'inherit' | 'off';
  readonly exec: (command: readonly string[], env: Readonly<Record<string, string>>) => Promise<InlineIsolatedExecResult> | InlineIsolatedExecResult;
}

export interface InlineIsolatedSecretRunResult {
  readonly triage: Extract<ShellIsolationTriage, { allowed: true }>;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly output: string;
  readonly leaseRevoked: boolean;
}

/** Scrub both standard gitleaks patterns and all non-empty leased secret literals (raw/base64/URL-encoded). */
export function redactLeasedSecrets(text: string, leasedValues: readonly string[]): string {
  let out = redactSecretText(text);
  for (const secret of leasedValues) {
    if (!secret) continue;
    const forms = new Set([
      secret,
      Buffer.from(secret, 'utf8').toString('base64'),
      encodeURIComponent(secret),
    ]);
    for (const form of forms) {
      if (!form) continue;
      if (out.includes(form)) {
        out = out.split(form).join('[REDACTED]');
      }
    }
  }
  return out;
}

/**
 * WORKER-UNIFY §S-K: execute a single secret-bearing command in `inline-isolated`:
 *   1. Triage via `triageShellIsolation` (must classify as `inline-isolated` and strip parent secrets).
 *   2. Lease short-lived secret(s) from the vault for this single command only.
 *   3. Inject leased env into the isolated child process only (never mutates parent/session env).
 *   4. Revoke lease in `finally` (failing closed if revoke throws) and redact all leased secret values from stdout/stderr/output (value count = 0).
 */
export async function runInlineIsolatedSecretCommand(
  input: InlineIsolatedSecretRunInput,
): Promise<InlineIsolatedSecretRunResult> {
  const triage = triageShellIsolation(
    {
      command: input.command,
      mode: 'inline',
      sandbox: input.sandbox,
      network: input.network,
      env: input.env,
      requiresSecret: true,
    },
    input.parentEnv,
  );
  if (!triage.allowed || triage.isolation !== 'inline-isolated') {
    throw new Error(`inline-isolated secret command rejected: ${triage.reason}`);
  }
  const lease = input.vault.lease(input.scope);
  const secretValues = Object.values(lease.env).filter((v) => v.length > 0);
  const childEnv: Record<string, string> = { ...triage.env, ...lease.env };
  let raw: InlineIsolatedExecResult | undefined;
  let runError: unknown;
  let revokeError: unknown;
  let leaseRevoked = false;
  try {
    raw = await input.exec(input.command, childEnv);
  } catch (err) {
    runError = err;
  } finally {
    try {
      lease.revoke();
      leaseRevoked = true;
    } catch (err) {
      revokeError = err;
    }
  }
  if (runError !== undefined) throw runError;
  if (revokeError !== undefined) {
    const msg = revokeError instanceof Error ? revokeError.message : String(revokeError);
    throw new Error(`inline-isolated lease revoke failed: ${msg}`);
  }
  const result = raw!;
  const stdout = redactLeasedSecrets(result.stdout, secretValues);
  const stderr = redactLeasedSecrets(result.stderr, secretValues);
  const combined = [stdout, stderr].filter(Boolean).join('\n');
  return {
    triage,
    exitCode: result.exitCode,
    stdout,
    stderr,
    output: combined,
    leaseRevoked,
  };
}
