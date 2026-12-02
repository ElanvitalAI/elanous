// RUNCODE-TYPED-SDK (0.4.12 · P1 · Code mode step 3):
// Read-only `RunCode` execution surface with a typed `eln` SDK, canonical `WORKER-UNIFY`
// (`kind: 'script'`) spawn/event contract, background capsule routing, and tamper-evident
// promotion to signed recipes (fail-closed on mutation, escape, or invalid signature).

import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactSecretText } from '../debug/log.js';
import type { WorkerEvent, WorkerSpawnSpec } from '../worker/contract.js';

export interface RunCodePolicy {
  readonly defaultTimeoutMs: number;
  readonly maxTimeoutMs: number;
  readonly maxOutputBytes: number;
  readonly maxSdkCalls: number;
  readonly backgroundCapsuleThresholdMs: number;
}

const DEFAULT_POLICY_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../graphs/policies/run-code-sdk.yaml',
);

function parseYamlPositiveInt(raw: string, key: string): number {
  const match = new RegExp(`^${key}:\\s*(\\d+)\\s*$`, 'm').exec(raw);
  if (!match) throw new Error(`missing RunCode policy key: ${key}`);
  const value = Number.parseInt(match[1]!, 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`invalid RunCode policy key: ${key}`);
  }
  return value;
}

export function loadRunCodePolicy(policyPath = DEFAULT_POLICY_PATH): RunCodePolicy {
  const raw = readFileSync(policyPath, 'utf8');
  return {
    defaultTimeoutMs: parseYamlPositiveInt(raw, 'default_timeout_ms'),
    maxTimeoutMs: parseYamlPositiveInt(raw, 'max_timeout_ms'),
    maxOutputBytes: parseYamlPositiveInt(raw, 'max_output_bytes'),
    maxSdkCalls: parseYamlPositiveInt(raw, 'max_sdk_calls'),
    backgroundCapsuleThresholdMs: parseYamlPositiveInt(raw, 'background_capsule_threshold_ms'),
  };
}

export type RunCodeSdkCapability =
  | 'status.read'
  | 'work.read'
  | 'msg.read'
  | 'pr.read'
  | 'files.read'
  | 'git.read';

export const ALL_READ_ONLY_SDK_CAPABILITIES: readonly RunCodeSdkCapability[] = [
  'status.read',
  'work.read',
  'msg.read',
  'pr.read',
  'files.read',
  'git.read',
];

/** Strictly read-only typed `eln` SDK exposed inside `RunCode`. Zero write/exec methods. */
export interface ElnReadOnlySdk {
  readonly status: () => Promise<Readonly<Record<string, unknown>>>;
  readonly work: {
    readonly list: (version?: string) => Promise<readonly Readonly<Record<string, unknown>>[]>;
    readonly who: (cellId: string, version?: string) => Promise<Readonly<Record<string, unknown>> | null>;
  };
  readonly msg: {
    readonly list: (recipient: string, afterId?: number) => Promise<readonly Readonly<Record<string, unknown>>[]>;
  };
  readonly pr: {
    readonly list: (search?: string) => Promise<readonly Readonly<Record<string, unknown>>[]>;
  };
  readonly files: {
    readonly read: (relPath: string) => Promise<string>;
    readonly glob: (pattern: string) => Promise<readonly string[]>;
  };
  readonly git: {
    readonly log: (limit?: number) => Promise<readonly string[]>;
    readonly diffStat: (ref?: string) => Promise<string>;
  };
}

export interface RunCodeSdkProvider {
  readonly cwd: string;
  readonly status?: () => Promise<Readonly<Record<string, unknown>>>;
  readonly workList?: (version?: string) => Promise<readonly Readonly<Record<string, unknown>>[]>;
  readonly workWho?: (cellId: string, version?: string) => Promise<Readonly<Record<string, unknown>> | null>;
  readonly msgList?: (recipient: string, afterId?: number) => Promise<readonly Readonly<Record<string, unknown>>[]>;
  readonly prList?: (search?: string) => Promise<readonly Readonly<Record<string, unknown>>[]>;
  readonly fileRead?: (absPath: string) => Promise<string>;
  readonly fileGlob?: (pattern: string, cwd: string) => Promise<readonly string[]>;
  readonly gitLog?: (limit: number) => Promise<readonly string[]>;
  readonly gitDiffStat?: (ref?: string) => Promise<string>;
}

const FORBIDDEN_PATTERNS: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
  { label: 'child_process', re: /\bchild_process\b/ },
  { label: 'Bun.spawn', re: /\bBun\s*\.\s*(?:spawn|spawnSync|write|serve|listen)\b/ },
  { label: 'fs-write', re: /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|rmSync|unlinkSync|mkdirSync|renameSync)\b/ },
  { label: 'network-fetch', re: /\b(?:fetch|WebSocket|XMLHttpRequest)\s*\(/ },
  { label: 'process-access', re: /\bprocess\s*\.\s*(?:env|exit|kill|chdir|binding|dlopen)\b/ },
  { label: 'dynamic-eval', re: /\b(?:eval|Function)\s*\(/ },
  { label: 'dynamic-import', re: /\b(?:import|require)\s*\(/ },
  { label: 'global-escape', re: /\b(?:globalThis|global|window|self)\b/ },
  { label: 'constructor-escape', re: /\bconstructor\s*(?:\[|\.\s*constructor)/ },
];

/**
 * Fail-closed static guard enforcing read-only RunCode source (no process/fs-write/network/escape).
 */
export function assertReadOnlyRunCodeSource(code: string): void {
  if (!code || typeof code !== 'string' || !code.trim()) {
    throw new Error('RunCode source must be a non-empty string');
  }
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.re.test(code)) {
      throw new Error(`RunCode read-only violation: forbidden construct (${rule.label})`);
    }
  }
}

export function resolveConfinedReadPath(cwd: string, relPath: string): string {
  if (!relPath || isAbsolute(relPath) || relPath.includes('\0') || relPath.includes('\\')) {
    throw new Error('RunCode files.read rejected: path must be relative inside workspace');
  }
  const root = resolve(cwd);
  const abs = resolve(root, relPath);
  const rel = relative(root, abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('RunCode files.read rejected: path escapes workspace root');
  }
  return abs;
}

export interface RunCodeRequest {
  readonly code: string;
  readonly timeoutMs?: number;
  readonly background?: boolean;
  readonly label?: string;
  readonly capabilities?: readonly RunCodeSdkCapability[];
  readonly host?: string;
}

export interface RunCodeCapsuleDecision {
  readonly mode: 'sync' | 'detach';
  readonly reason: 'explicit-background' | 'exceeds-sync-cap' | 'within-sync-cap';
  readonly thresholdMs: number;
  readonly requestedTimeoutMs: number;
}

export function classifyRunCodeCapsule(
  req: Pick<RunCodeRequest, 'timeoutMs' | 'background'>,
  policy: RunCodePolicy = loadRunCodePolicy(),
): RunCodeCapsuleDecision {
  const requestedTimeoutMs = Math.min(
    Math.max(1, req.timeoutMs ?? policy.defaultTimeoutMs),
    policy.maxTimeoutMs,
  );
  if (req.background === true) {
    return {
      mode: 'detach',
      reason: 'explicit-background',
      thresholdMs: policy.backgroundCapsuleThresholdMs,
      requestedTimeoutMs,
    };
  }
  if (requestedTimeoutMs > policy.backgroundCapsuleThresholdMs) {
    return {
      mode: 'detach',
      reason: 'exceeds-sync-cap',
      thresholdMs: policy.backgroundCapsuleThresholdMs,
      requestedTimeoutMs,
    };
  }
  return {
    mode: 'sync',
    reason: 'within-sync-cap',
    thresholdMs: policy.backgroundCapsuleThresholdMs,
    requestedTimeoutMs,
  };
}

/** Canonical WORKER-UNIFY `kind: 'script'` spawn spec for a read-only RunCode execution. */
export function buildRunCodeWorkerSpec(
  req: RunCodeRequest,
  policy: RunCodePolicy = loadRunCodePolicy(),
): WorkerSpawnSpec {
  assertReadOnlyRunCodeSource(req.code);
  const wallClockMs = Math.min(Math.max(1, req.timeoutMs ?? policy.defaultTimeoutMs), policy.maxTimeoutMs);
  const codeHash = createHash('sha256').update(req.code).digest('hex').slice(0, 12);
  return {
    kind: 'script',
    isolation: 'inline-isolated',
    ...(req.host ? { host: req.host } : {}),
    budget: { wallClockMs, turns: 1 },
    command: `runcode:readonly:${req.label ?? 'script'}#${codeHash}`,
  };
}

export interface RunCodeExecutionResult {
  readonly ok: boolean;
  readonly runId: string;
  readonly codeSha256: string;
  readonly capsule: RunCodeCapsuleDecision;
  readonly workerSpec: WorkerSpawnSpec;
  readonly events: readonly WorkerEvent[];
  readonly sdkCallsUsed: number;
  readonly value?: unknown;
  readonly outputText: string;
  readonly truncated: boolean;
  readonly error?: string;
}

/**
 * Execute read-only branching JS/TS logic against the typed `eln` SDK in a single turn.
 * Enforces static read-only validation, capability allowlist, SDK call budget, output byte cap,
 * secret redaction, timeout bound, and canonical `WORKER-UNIFY` (`kind: 'script'`) events.
 */
export async function executeReadOnlyRunCode(
  req: RunCodeRequest,
  provider: RunCodeSdkProvider,
  policy: RunCodePolicy = loadRunCodePolicy(),
): Promise<RunCodeExecutionResult> {
  const runId = `runcode-${randomUUID().slice(0, 12)}`;
  const codeSha256 = createHash('sha256').update(req.code ?? '').digest('hex');
  const capsule = classifyRunCodeCapsule(req, policy);
  const events: WorkerEvent[] = [];

  try {
    assertReadOnlyRunCodeSource(req.code);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    events.push({ kind: 'state', state: 'failed', message });
    events.push({ kind: 'result', ok: false, summary: message });
    return {
      ok: false,
      runId,
      codeSha256,
      capsule,
      workerSpec: {
        kind: 'script',
        isolation: 'inline-isolated',
        budget: { wallClockMs: capsule.requestedTimeoutMs, turns: 1 },
        command: `runcode:rejected#${codeSha256.slice(0, 12)}`,
      },
      events,
      sdkCallsUsed: 0,
      outputText: '',
      truncated: false,
      error: message,
    };
  }

  const workerSpec = buildRunCodeWorkerSpec(req, policy);
  const allowedCaps = new Set<RunCodeSdkCapability>(req.capabilities ?? ALL_READ_ONLY_SDK_CAPABILITIES);
  let sdkCallsUsed = 0;

  const meter = (cap: RunCodeSdkCapability): void => {
    if (!allowedCaps.has(cap)) {
      throw new Error(`RunCode capability denied: ${cap}`);
    }
    sdkCallsUsed += 1;
    if (sdkCallsUsed > policy.maxSdkCalls) {
      throw new Error(`RunCode SDK call budget exceeded (${policy.maxSdkCalls})`);
    }
  };

  const eln: ElnReadOnlySdk = Object.freeze({
    status: async () => {
      meter('status.read');
      return Object.freeze({ ...(await (provider.status?.() ?? Promise.resolve({}))) });
    },
    work: Object.freeze({
      list: async (version?: string) => {
        meter('work.read');
        return Object.freeze([...(await (provider.workList?.(version) ?? Promise.resolve([])))]);
      },
      who: async (cellId: string, version?: string) => {
        meter('work.read');
        return await (provider.workWho?.(cellId, version) ?? Promise.resolve(null));
      },
    }),
    msg: Object.freeze({
      list: async (recipient: string, afterId?: number) => {
        meter('msg.read');
        return Object.freeze([...(await (provider.msgList?.(recipient, afterId) ?? Promise.resolve([])))]);
      },
    }),
    pr: Object.freeze({
      list: async (search?: string) => {
        meter('pr.read');
        return Object.freeze([...(await (provider.prList?.(search) ?? Promise.resolve([])))]);
      },
    }),
    files: Object.freeze({
      read: async (relPath: string) => {
        meter('files.read');
        const abs = resolveConfinedReadPath(provider.cwd, relPath);
        if (provider.fileRead) return await provider.fileRead(abs);
        return readFileSync(abs, 'utf8');
      },
      glob: async (pattern: string) => {
        meter('files.read');
        return Object.freeze([...(await (provider.fileGlob?.(pattern, provider.cwd) ?? Promise.resolve([])))]);
      },
    }),
    git: Object.freeze({
      log: async (limit = 10) => {
        meter('git.read');
        const bounded = Math.max(1, Math.min(100, Math.floor(limit)));
        return Object.freeze([...(await (provider.gitLog?.(bounded) ?? Promise.resolve([])))]);
      },
      diffStat: async (ref?: string) => {
        meter('git.read');
        return await (provider.gitDiffStat?.(ref) ?? Promise.resolve(''));
      },
    }),
  });

  events.push({ kind: 'state', state: 'working', message: `RunCode (${capsule.mode})` });
  events.push({ kind: 'tool', name: 'RunCode', phase: 'start', summary: req.label ?? 'readonly-script' });

  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
    argName: string,
    body: string,
  ) => (sdk: ElnReadOnlySdk) => Promise<unknown>;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const fn = new AsyncFunction('eln', `"use strict";\n${req.code}`);
    const value = await Promise.race([
      fn(eln),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`RunCode timed out after ${capsule.requestedTimeoutMs}ms`)), capsule.requestedTimeoutMs);
      }),
    ]);
    const serialized = typeof value === 'string' ? value : JSON.stringify(value ?? null);
    const redacted = redactSecretText(serialized);
    const truncated = Buffer.byteLength(redacted, 'utf8') > policy.maxOutputBytes;
    const outputText = truncated ? `${redacted.slice(0, policy.maxOutputBytes)}\n[truncated]` : redacted;
    events.push({ kind: 'output', stream: 'stdout', text: outputText });
    events.push({ kind: 'tool', name: 'RunCode', phase: 'end', ok: true, summary: `${sdkCallsUsed} sdk calls` });
    events.push({ kind: 'result', ok: true, summary: outputText.slice(0, 200) });
    events.push({ kind: 'state', state: 'done', message: `completed (${sdkCallsUsed} sdk calls)` });
    return {
      ok: true,
      runId,
      codeSha256,
      capsule,
      workerSpec,
      events,
      sdkCallsUsed,
      value,
      outputText,
      truncated,
    };
  } catch (err) {
    const message = redactSecretText(err instanceof Error ? err.message : String(err));
    events.push({ kind: 'output', stream: 'stderr', text: message });
    events.push({ kind: 'tool', name: 'RunCode', phase: 'end', ok: false, summary: message });
    events.push({ kind: 'result', ok: false, summary: message });
    events.push({ kind: 'state', state: 'failed', message });
    return {
      ok: false,
      runId,
      codeSha256,
      capsule,
      workerSpec,
      events,
      sdkCallsUsed,
      outputText: '',
      truncated: false,
      error: message,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface SignedRunCodeRecipe {
  readonly schema: 'runcode-recipe/v1';
  readonly recipeId: string;
  readonly name: string;
  readonly description: string;
  readonly readOnly: true;
  readonly code: string;
  readonly codeSha256: string;
  readonly capabilities: readonly RunCodeSdkCapability[];
  readonly promotedBy: string;
  readonly promotedAt: string;
  readonly signatureAlg: 'hmac-sha256';
  readonly signature: string;
}

function canonicalRecipeSigningPayload(recipe: Omit<SignedRunCodeRecipe, 'signature'>): string {
  return JSON.stringify({
    schema: recipe.schema,
    recipeId: recipe.recipeId,
    name: recipe.name,
    description: recipe.description,
    readOnly: recipe.readOnly,
    code: recipe.code,
    codeSha256: recipe.codeSha256,
    capabilities: [...recipe.capabilities].sort(),
    promotedBy: recipe.promotedBy,
    promotedAt: recipe.promotedAt,
    signatureAlg: recipe.signatureAlg,
  });
}

/**
 * Promote a verified read-only RunCode script into a tamper-evident signed recipe.
 * Fails closed if code violates read-only policy or signing key is empty.
 */
export function promoteRunCodeToSignedRecipe(input: {
  readonly recipeId: string;
  readonly name: string;
  readonly description: string;
  readonly code: string;
  readonly capabilities?: readonly RunCodeSdkCapability[];
  readonly promotedBy: string;
  readonly signingKey: string;
  readonly promotedAt?: string;
}): SignedRunCodeRecipe {
  assertReadOnlyRunCodeSource(input.code);
  if (!input.recipeId.trim() || !input.name.trim() || !input.promotedBy.trim()) {
    throw new Error('signed recipe promotion requires recipeId, name, and promotedBy');
  }
  if (!input.signingKey || input.signingKey.length < 16) {
    throw new Error('signed recipe promotion requires a signing key (>= 16 chars)');
  }
  const capabilities = [...new Set(input.capabilities ?? ALL_READ_ONLY_SDK_CAPABILITIES)].sort();
  const codeSha256 = createHash('sha256').update(input.code).digest('hex');
  const unsigned: Omit<SignedRunCodeRecipe, 'signature'> = {
    schema: 'runcode-recipe/v1',
    recipeId: input.recipeId.trim(),
    name: input.name.trim(),
    description: input.description.trim(),
    readOnly: true,
    code: input.code,
    codeSha256,
    capabilities,
    promotedBy: input.promotedBy.trim(),
    promotedAt: input.promotedAt ?? new Date().toISOString(),
    signatureAlg: 'hmac-sha256',
  };
  const signature = createHmac('sha256', input.signingKey)
    .update(canonicalRecipeSigningPayload(unsigned))
    .digest('hex');
  return { ...unsigned, signature };
}

/** Verify a signed RunCode recipe before execution (fail-closed on hash, read-only, or signature mismatch). */
export function verifySignedRunCodeRecipe(
  recipe: SignedRunCodeRecipe,
  signingKey: string,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (!signingKey || signingKey.length < 16) return { ok: false, reason: 'missing-signing-key' };
  if (recipe.schema !== 'runcode-recipe/v1' || recipe.readOnly !== true || recipe.signatureAlg !== 'hmac-sha256') {
    return { ok: false, reason: 'invalid-recipe-header' };
  }
  try {
    assertReadOnlyRunCodeSource(recipe.code);
  } catch {
    return { ok: false, reason: 'read-only-policy-violation' };
  }
  const expectedCodeHash = createHash('sha256').update(recipe.code).digest('hex');
  if (expectedCodeHash !== recipe.codeSha256) {
    return { ok: false, reason: 'code-sha256-mismatch' };
  }
  const { signature, ...unsigned } = recipe;
  const expectedSig = createHmac('sha256', signingKey)
    .update(canonicalRecipeSigningPayload(unsigned))
    .digest('hex');
  const a = Buffer.from(signature, 'hex');
  const b = Buffer.from(expectedSig, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: 'signature-mismatch' };
  }
  return { ok: true };
}
