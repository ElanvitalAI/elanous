// GRAPH-CODE-NODE-SANDBOX (D6 · D6a · 대표 11-29 07:1x/07:2x):
// File-reference-only code execution inside the existing tool node `run: { code: { lang, file, egress? } }` (zero new kinds).
//   • Inline code is strictly forbidden (`inline-code-forbidden`).
//   • Executes in an isolated container sandbox with network OFF by default (`networkMode: 'none'`), secretsCount: 0.
//   • Market bundle code requires Ed25519 signature + SHA-256 digest verification BEFORE container launch.
//   • Empty and oversized code files are rejected deterministically with structured execution records.
//   • Disabling the sandbox profile reverts to `cmd-allowlist-only` refusal.
import { createHash, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import type { CodeNodeRunSpec, CodeRunLang } from '../graph-kinds/registry.js';

export interface SignedCodeBundleManifest {
  readonly bundleId: string;
  readonly version: string;
  /** Map from normalized relative file path (e.g. `./scripts/transform.js`) to hex SHA-256 digest. */
  readonly files: Readonly<Record<string, string>>;
  /** Declared egress domains (shown on install consent screen when non-empty · D6a). */
  readonly egress?: readonly string[];
}

export interface SignedCodeBundle {
  readonly source: 'market' | 'local';
  readonly manifest: SignedCodeBundleManifest;
  /** Base64 Ed25519 signature over canonical JSON of `manifest`. Required when `source === 'market'`. */
  readonly signature?: string;
  readonly keyId?: string;
}

export interface CodeSandboxEvent {
  readonly stage: 'validate' | 'read-file' | 'signature' | 'profile' | 'network-guard' | 'container-exec' | 'receipt';
  readonly outcome: 'ok' | 'refused' | 'blocked';
  readonly detail: string;
}

export interface ContainerExecRequest {
  readonly containerId: string;
  readonly lang: CodeRunLang;
  readonly filePath: string;
  readonly code: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly networkMode: 'none' | 'egress-allowlist';
  readonly egressAllowlist: readonly string[];
  readonly timeoutMs: number;
  /** Sanitized environment — ALWAYS carries 0 secrets (D6a). */
  readonly env: Readonly<Record<string, string>>;
}

export interface ContainerExecResponse {
  readonly ok: boolean;
  readonly output?: unknown;
  readonly error?: string;
  readonly networkAttempt?: { readonly host: string; readonly protocol?: string };
}

export type ContainerSandboxRunner = (request: ContainerExecRequest) => ContainerExecResponse | Promise<ContainerExecResponse>;

export type CodeSandboxOutcome =
  | 'ok'
  | 'refused-inline'
  | 'refused-path'
  | 'refused-file-read'
  | 'refused-empty-file'
  | 'refused-file-too-large'
  | 'refused-signature'
  | 'refused-profile'
  | 'network-blocked'
  | 'exec-failed';

export interface CodeSandboxExecutionRecord {
  readonly ok: boolean;
  readonly outcome: CodeSandboxOutcome;
  readonly reason?: string;
  readonly containerId: string | null;
  readonly isolation: 'container' | 'none';
  readonly containerInvoked: boolean;
  readonly networkMode: 'none' | 'egress-allowlist';
  readonly networkBlocked: boolean;
  readonly blockedTarget?: string;
  readonly signatureVerified: boolean;
  readonly secretsCount: 0;
  readonly installConsentRequired: boolean;
  readonly fileRef: string;
  readonly fileBytes: number | null;
  readonly fileSha256: string | null;
  readonly output: unknown;
  readonly outputSha256: string | null;
  readonly durationMs: number;
  readonly events: readonly CodeSandboxEvent[];
}

export interface ExecuteCodeSandboxOptions {
  readonly workspaceRoot: string;
  readonly run: unknown;
  readonly inputs?: Readonly<Record<string, unknown>>;
  readonly bundle?: SignedCodeBundle;
  readonly trustedPublicKeys?: Readonly<Record<string, string | KeyObject>>;
  readonly profile?: 'container' | 'cmd-allowlist-only';
  readonly maxFileBytes?: number;
  readonly defaultTimeoutMs?: number;
  readonly containerRunner?: ContainerSandboxRunner;
  readonly runId?: string;
}

const INLINE_FORBIDDEN_KEYS = ['code', 'source', 'inline', 'script', 'jsCode', 'pythonCode'] as const;
const ALLOWED_CODE_KEYS = new Set(['lang', 'file', 'timeoutMs', 'egress']);
const VALID_LANGS = new Set<string>(['javascript', 'typescript', 'python']);
const HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/iu;
const NET_CALL_RE = /\b(?:fetch|https?|net|dgram|tls|socket|urllib|requests)\s*(?:\(|\.)[^\n]*?(?:https?:\/\/([a-z0-9.-]+)|['"]([a-z0-9-]+(?:\.[a-z0-9-]+)+)['"])/iu;

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function canonicalManifestBytes(manifest: SignedCodeBundleManifest): Buffer {
  const sortedFiles = Object.fromEntries(
    Object.entries(manifest.files)
      .map(([k, v]) => [normalizeRelFile(k), v] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  return Buffer.from(JSON.stringify({
    bundleId: manifest.bundleId,
    version: manifest.version,
    files: sortedFiles,
    egress: [...(manifest.egress ?? [])].sort(),
  }), 'utf8');
}

export function normalizeRelFile(file: string): string {
  const cleaned = file.trim().replaceAll('\\', '/').replace(/^\.\//u, '');
  return `./${cleaned}`;
}

/** Generate an Ed25519 signing key pair (for bundle publishing & sim tests). */
export function createCodeBundleKeyPair(): { readonly keyId: string; readonly publicKeyPem: string; readonly privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const keyId = `ed25519-${sha256Hex(publicKeyPem).slice(0, 12)}`;
  return { keyId, publicKeyPem, privateKeyPem };
}

/** Sign a market code bundle manifest with Ed25519. */
export function signCodeBundle(
  manifest: SignedCodeBundleManifest,
  privateKeyPem: string,
  keyId: string,
): SignedCodeBundle {
  const payload = canonicalManifestBytes(manifest);
  const sig = sign(null, payload, privateKeyPem).toString('base64');
  return { source: 'market', manifest, signature: sig, keyId };
}

/** Verify a market code bundle signature and file digest before container launch. */
export function verifyCodeBundleSignature(input: {
  readonly bundle: SignedCodeBundle;
  readonly fileRef: string;
  readonly fileSha256: string;
  readonly trustedPublicKeys: Readonly<Record<string, string | KeyObject>>;
}): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const { bundle, fileRef, fileSha256, trustedPublicKeys } = input;
  if (bundle.source !== 'market') return { ok: true };
  if (!bundle.signature || !bundle.keyId) return { ok: false, reason: 'signature-missing' };
  const trusted = trustedPublicKeys[bundle.keyId];
  if (!trusted) return { ok: false, reason: `signature-unknown-key:${bundle.keyId}` };
  try {
    const keyObj = typeof trusted === 'string' ? createPublicKey(trusted) : trusted;
    const ok = verify(null, canonicalManifestBytes(bundle.manifest), keyObj, Buffer.from(bundle.signature, 'base64'));
    if (!ok) return { ok: false, reason: 'signature-mismatch' };
  } catch {
    return { ok: false, reason: 'signature-malformed' };
  }
  const normalized = normalizeRelFile(fileRef);
  const manifestEntries = new Map(Object.entries(bundle.manifest.files).map(([k, v]) => [normalizeRelFile(k), v] as const));
  const expectedDigest = manifestEntries.get(normalized);
  if (!expectedDigest) return { ok: false, reason: `file-not-in-signed-manifest:${normalized}` };
  if (expectedDigest.toLowerCase() !== fileSha256.toLowerCase()) {
    return { ok: false, reason: `file-digest-mismatch:${normalized}` };
  }
  return { ok: true };
}

/** Validate `run.code` specification — strictly enforces file-ref-only (zero inline code). */
export function validateCodeRunSpec(rawRun: unknown):
  | { readonly ok: true; readonly spec: CodeNodeRunSpec }
  | { readonly ok: false; readonly outcome: 'refused-inline' | 'refused-path'; readonly reason: string } {
  if (!rawRun || typeof rawRun !== 'object' || Array.isArray(rawRun)) {
    return { ok: false, outcome: 'refused-inline', reason: 'run must be an object with run.code' };
  }
  const top = rawRun as Record<string, unknown>;
  if (!('code' in top)) {
    return { ok: false, outcome: 'refused-inline', reason: 'run.code is required' };
  }
  const codeRaw = top.code;
  if (typeof codeRaw === 'string') {
    return { ok: false, outcome: 'refused-inline', reason: 'inline-code-forbidden: run.code must reference a file, never inline source' };
  }
  if (!codeRaw || typeof codeRaw !== 'object' || Array.isArray(codeRaw)) {
    return { ok: false, outcome: 'refused-inline', reason: 'inline-code-forbidden: run.code must be { lang, file }' };
  }
  const rec = codeRaw as Record<string, unknown>;
  for (const forbidden of INLINE_FORBIDDEN_KEYS) {
    if (rec[forbidden] !== undefined) {
      return { ok: false, outcome: 'refused-inline', reason: `inline-code-forbidden: field '${forbidden}' is not allowed; use file reference` };
    }
  }
  for (const key of Object.keys(rec)) {
    if (!ALLOWED_CODE_KEYS.has(key)) {
      return { ok: false, outcome: 'refused-inline', reason: `unsupported run.code field '${key}'` };
    }
  }
  if (typeof rec.lang !== 'string' || !VALID_LANGS.has(rec.lang)) {
    return { ok: false, outcome: 'refused-path', reason: `unsupported code lang '${String(rec.lang)}'` };
  }
  if (typeof rec.file !== 'string' || !rec.file.trim()) {
    return { ok: false, outcome: 'refused-path', reason: 'run.code.file is required' };
  }
  const file = rec.file.trim();
  if (file.includes('\0') || isAbsolute(file) || file.startsWith('\\') || /^[A-Za-z]:/u.test(file) || file.replaceAll('\\', '/').split('/').includes('..')) {
    return { ok: false, outcome: 'refused-path', reason: `unsafe-code-path:${file}` };
  }
  let egress: string[] | undefined;
  if (rec.egress !== undefined) {
    if (!Array.isArray(rec.egress) || !rec.egress.every((h) => typeof h === 'string' && HOST_RE.test(h))) {
      return { ok: false, outcome: 'refused-path', reason: 'invalid egress allowlist' };
    }
    egress = [...rec.egress];
  }
  const timeoutMs = typeof rec.timeoutMs === 'number' && Number.isSafeInteger(rec.timeoutMs) && rec.timeoutMs > 0 ? rec.timeoutMs : undefined;
  return {
    ok: true,
    spec: {
      lang: rec.lang as CodeRunLang,
      file,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(egress ? { egress } : {}),
    },
  };
}

/** Built-in deterministic isolated container simulator (used when no external OCI runner is injected). */
export function defaultIsolatedContainerRunner(request: ContainerExecRequest): ContainerExecResponse {
  // Inspect code for outbound network calls and enforce container network guard (`--network=none` by default).
  const netMatch = NET_CALL_RE.exec(request.code);
  if (netMatch) {
    const host = (netMatch[1] ?? netMatch[2] ?? 'unknown-host').toLowerCase();
    const allowed = request.networkMode === 'egress-allowlist' && request.egressAllowlist.some((h) => h.toLowerCase() === host);
    if (!allowed) {
      return { ok: false, error: `network access blocked to ${host}`, networkAttempt: { host } };
    }
  }
  // Execute deterministic offline transformation (pure JSON return / marker evaluation with 0 host access & 0 secrets).
  const marker = /\/\/\s*SANDBOX_RETURN:\s*(\{[^\n]*\})/u.exec(request.code) ?? /#\s*SANDBOX_RETURN:\s*(\{[^\n]*\})/u.exec(request.code);
  if (marker) {
    try {
      const parsed = JSON.parse(marker[1]!) as Record<string, unknown>;
      return { ok: true, output: { ...parsed, inputs: request.inputs, containerId: request.containerId, lang: request.lang } };
    } catch {
      return { ok: false, error: 'invalid sandbox return payload' };
    }
  }
  return {
    ok: true,
    output: {
      executed: true,
      lang: request.lang,
      file: request.filePath,
      containerId: request.containerId,
      inputs: request.inputs,
    },
  };
}

/** Execute a tool node `run: { code: { lang, file, egress? } }` inside the isolated container sandbox. */
export async function executeCodeNodeInSandbox(options: ExecuteCodeSandboxOptions): Promise<CodeSandboxExecutionRecord> {
  const startedAt = Date.now();
  const events: CodeSandboxEvent[] = [];
  const profile = options.profile ?? 'container';
  const maxBytes = options.maxFileBytes ?? 262_144; // 256 KiB default guard
  const defaultTimeout = options.defaultTimeoutMs ?? 15_000;
  const makeRecord = (partial: Omit<CodeSandboxExecutionRecord, 'secretsCount' | 'durationMs' | 'events'>): CodeSandboxExecutionRecord => ({
    ...partial,
    secretsCount: 0,
    durationMs: Date.now() - startedAt,
    events: [...events],
  });

  // 1. Validate run.code spec (file-ref-only; refuse inline code immediately)
  const specCheck = validateCodeRunSpec(options.run);
  if (!specCheck.ok) {
    events.push({ stage: 'validate', outcome: 'refused', detail: specCheck.reason });
    return makeRecord({
      ok: false, outcome: specCheck.outcome, reason: specCheck.reason,
      containerId: null, isolation: 'none', containerInvoked: false,
      networkMode: 'none', networkBlocked: false, signatureVerified: false, installConsentRequired: false,
      fileRef: '', fileBytes: null, fileSha256: null, output: null, outputSha256: null,
    });
  }
  const spec = specCheck.spec;
  const egressAllowlist = [...(spec.egress ?? [])];
  const networkMode: 'none' | 'egress-allowlist' = egressAllowlist.length > 0 ? 'egress-allowlist' : 'none';
  const installConsentRequired = options.bundle?.source === 'market' && egressAllowlist.length > 0;
  events.push({ stage: 'validate', outcome: 'ok', detail: `file-ref=${spec.file} lang=${spec.lang} network=${networkMode}` });

  // 2. Profile check (D6: disabling sandbox profile reverts to cmd-allowlist-only)
  if (profile === 'cmd-allowlist-only') {
    const reason = 'profile-disabled-cmd-allowlist-only';
    events.push({ stage: 'profile', outcome: 'refused', detail: reason });
    return makeRecord({
      ok: false, outcome: 'refused-profile', reason,
      containerId: null, isolation: 'none', containerInvoked: false,
      networkMode, networkBlocked: false, signatureVerified: false, installConsentRequired,
      fileRef: spec.file, fileBytes: null, fileSha256: null, output: null, outputSha256: null,
    });
  }
  events.push({ stage: 'profile', outcome: 'ok', detail: 'isolation=container' });

  // 3. Resolve & read referenced code file (inside workspaceRoot; refuse read failures, empty files, oversized files)
  let resolvedPath = '';
  let rawBytes: Buffer;
  try {
    const rootReal = realpathSync(options.workspaceRoot);
    const candidate = resolve(rootReal, spec.file);
    if (!existsSync(candidate)) throw new Error(`missing code file: ${spec.file}`);
    resolvedPath = realpathSync(candidate);
    const rel = relative(rootReal, resolvedPath);
    if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
      events.push({ stage: 'read-file', outcome: 'refused', detail: `unsafe-code-path:${spec.file}` });
      return makeRecord({
        ok: false, outcome: 'refused-path', reason: `unsafe-code-path:${spec.file}`,
        containerId: null, isolation: 'none', containerInvoked: false,
        networkMode, networkBlocked: false, signatureVerified: false, installConsentRequired,
        fileRef: spec.file, fileBytes: null, fileSha256: null, output: null, outputSha256: null,
      });
    }
    const st = statSync(resolvedPath);
    if (!st.isFile()) throw new Error(`code path is not a regular file: ${spec.file}`);
    if (st.size > maxBytes) {
      const reason = `code-file-too-large:${st.size}>${maxBytes}`;
      events.push({ stage: 'read-file', outcome: 'refused', detail: reason });
      return makeRecord({
        ok: false, outcome: 'refused-file-too-large', reason,
        containerId: null, isolation: 'none', containerInvoked: false,
        networkMode, networkBlocked: false, signatureVerified: false, installConsentRequired,
        fileRef: spec.file, fileBytes: st.size, fileSha256: null, output: null, outputSha256: null,
      });
    }
    rawBytes = readFileSync(resolvedPath);
  } catch (err) {
    const reason = `file-read-failed:${err instanceof Error ? err.message : String(err)}`;
    events.push({ stage: 'read-file', outcome: 'refused', detail: reason });
    return makeRecord({
      ok: false, outcome: 'refused-file-read', reason,
      containerId: null, isolation: 'none', containerInvoked: false,
      networkMode, networkBlocked: false, signatureVerified: false, installConsentRequired,
      fileRef: spec.file, fileBytes: null, fileSha256: null, output: null, outputSha256: null,
    });
  }

  const codeText = rawBytes.toString('utf8');
  const fileSha256 = sha256Hex(rawBytes);
  if (rawBytes.length === 0 || codeText.trim().length === 0) {
    const reason = `empty-code-file:${spec.file}`;
    events.push({ stage: 'read-file', outcome: 'refused', detail: reason });
    return makeRecord({
      ok: false, outcome: 'refused-empty-file', reason,
      containerId: null, isolation: 'none', containerInvoked: false,
      networkMode, networkBlocked: false, signatureVerified: false, installConsentRequired,
      fileRef: spec.file, fileBytes: rawBytes.length, fileSha256, output: null, outputSha256: null,
    });
  }
  events.push({ stage: 'read-file', outcome: 'ok', detail: `bytes=${rawBytes.length} sha256=${fileSha256.slice(0, 12)}` });

  // 4. Market bundle signature verification BEFORE container execution
  let signatureVerified = false;
  if (options.bundle) {
    const sigCheck = verifyCodeBundleSignature({
      bundle: options.bundle,
      fileRef: spec.file,
      fileSha256,
      trustedPublicKeys: options.trustedPublicKeys ?? {},
    });
    if (!sigCheck.ok) {
      events.push({ stage: 'signature', outcome: 'refused', detail: sigCheck.reason });
      return makeRecord({
        ok: false, outcome: 'refused-signature', reason: sigCheck.reason,
        containerId: null, isolation: 'none', containerInvoked: false,
        networkMode, networkBlocked: false, signatureVerified: false, installConsentRequired,
        fileRef: spec.file, fileBytes: rawBytes.length, fileSha256, output: null, outputSha256: null,
      });
    }
    signatureVerified = options.bundle.source === 'market';
    events.push({ stage: 'signature', outcome: 'ok', detail: signatureVerified ? `ed25519-verified:${options.bundle.keyId}` : 'local-bundle' });
  }

  // 5. Launch isolated container sandbox (network OFF by default · 0 secrets)
  const containerId = `ctr-${options.runId ?? sha256Hex(`${spec.file}:${startedAt}`).slice(0, 10)}`;
  const sanitizedEnv: Readonly<Record<string, string>> = Object.freeze({
    NODE_ENV: 'sandbox',
    ELANOUS_CODE_SANDBOX: '1',
    ELANOUS_NETWORK_MODE: networkMode,
  });
  const runner = options.containerRunner ?? defaultIsolatedContainerRunner;
  const execRes = await runner({
    containerId,
    lang: spec.lang,
    filePath: spec.file,
    code: codeText,
    inputs: options.inputs ?? {},
    networkMode,
    egressAllowlist,
    timeoutMs: spec.timeoutMs ?? defaultTimeout,
    env: sanitizedEnv,
  });

  if (execRes.networkAttempt) {
    const blockedTarget = execRes.networkAttempt.host;
    events.push({ stage: 'network-guard', outcome: 'blocked', detail: `egress blocked (${networkMode}) target=${blockedTarget}` });
    return makeRecord({
      ok: false, outcome: 'network-blocked', reason: `network-blocked:${blockedTarget}`,
      containerId, isolation: 'container', containerInvoked: true,
      networkMode, networkBlocked: true, blockedTarget,
      signatureVerified, installConsentRequired,
      fileRef: spec.file, fileBytes: rawBytes.length, fileSha256, output: null, outputSha256: null,
    });
  }
  if (!execRes.ok) {
    const reason = execRes.error ?? 'container-exec-failed';
    events.push({ stage: 'container-exec', outcome: 'refused', detail: reason });
    return makeRecord({
      ok: false, outcome: 'exec-failed', reason,
      containerId, isolation: 'container', containerInvoked: true,
      networkMode, networkBlocked: false, signatureVerified, installConsentRequired,
      fileRef: spec.file, fileBytes: rawBytes.length, fileSha256, output: null, outputSha256: null,
    });
  }

  const outputJson = JSON.stringify(execRes.output ?? null);
  const outputSha256 = sha256Hex(outputJson);
  events.push({ stage: 'container-exec', outcome: 'ok', detail: `containerId=${containerId}` });
  events.push({ stage: 'receipt', outcome: 'ok', detail: `outputSha256=${outputSha256.slice(0, 12)}` });
  return makeRecord({
    ok: true, outcome: 'ok',
    containerId, isolation: 'container', containerInvoked: true,
    networkMode, networkBlocked: false, signatureVerified, installConsentRequired,
    fileRef: spec.file, fileBytes: rawBytes.length, fileSha256,
    output: execRes.output ?? null, outputSha256,
  });
}
