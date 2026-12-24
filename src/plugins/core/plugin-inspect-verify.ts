// PLUGIN-INSPECT-VERIFY-SELFTEST (0.4.12 P1):
// User-side plugin self-verification:
//   - Plugin Card (capabilities, permissions, triggers, dependencies, registrar, trust, signature, changelog)
//   - Proof Bundle (SHA-256 integrity, Ed25519 signature verification, provenance, SBOM, static scan)
//   - `inspect` / `verify` (declared permissions vs static code usage reconciliation + sandbox dry-run)
//   - `self-test` (capability demonstration test execution)
//   - Permission escalation diff & explicit approval gate for plugin updates

import { createHash, verify as cryptoVerify } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { loadPluginManifestFromDir, type PluginCapability, type PluginManifest } from './manifest.js';
import { knownPackIds } from './known-packs.js';
import { isDeclarationOnlyStudio, type StudioDeclaration } from './studio.js';
import {
  inspectPluginSecurity,
  PluginCapabilityPolicy,
  type PluginScanLevel,
  type PluginSecurityFinding,
} from './capability-policy.js';
import { PluginTrustStore, type PluginTrustScope } from './trust-store.js';

export interface PluginTrustedKey {
  readonly keyId: string;
  readonly publicKey: string;
}

export interface PluginSignatureInfo {
  readonly signed: boolean;
  readonly algorithm: 'ed25519' | 'none';
  readonly keyId: string | null;
  readonly status: 'verified' | 'unsigned' | 'invalid';
  readonly detail: string;
}

export interface PluginChangelogEntry {
  readonly version: string;
  readonly summary: string;
}

export interface PluginCard {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly studio?: StudioDeclaration;
  readonly capabilities: {
    readonly commands: string[];
    readonly aiTools: string[];
    readonly skills: string[];
    readonly agents: string[];
    readonly nodes: string[];
    readonly workflows: string[];
    readonly routes: string[];
    readonly hooks: string[];
  };
  readonly permissions: ReadonlyArray<{
    readonly kind: string;
    readonly scope: string[];
  }>;
  readonly triggers: {
    readonly activationEvents: string[];
    readonly routeAliases: string[];
    readonly hookEvents: string[];
    readonly toolTriggers: string[];
  };
  readonly dependencies: {
    readonly plugins: string[];
    readonly widgets: string[];
    readonly runtime: string[];
  };
  readonly registrar: {
    readonly publisher: string;
    readonly market: string;
  };
  readonly trust: {
    readonly source: string;
    readonly scope: PluginTrustScope;
    readonly trusted: boolean;
    readonly scanLevel: PluginScanLevel;
  };
  readonly signature: PluginSignatureInfo;
  readonly changelog: PluginChangelogEntry[];
}

export interface PluginSbomDependency {
  readonly kind: 'plugin' | 'npm' | 'runtime';
  readonly name: string;
  readonly version?: string;
}

export interface PluginProofBundle {
  readonly schemaVersion: 'plugin-proof-bundle@1';
  readonly pluginId: string;
  readonly version: string;
  readonly integrity: {
    readonly algorithm: 'sha256';
    readonly digest: string;
    readonly fileDigests: Record<string, string>;
  };
  readonly signature: PluginSignatureInfo;
  readonly provenance: {
    readonly source: string;
    readonly market: string;
    readonly repo?: string;
    readonly commit?: string;
    readonly builtAt?: string;
    readonly installedAt?: string;
  };
  readonly sbom: {
    readonly format: 'elanous-sbom@1';
    readonly fileCount: number;
    readonly totalBytes: number;
    readonly dependencies: PluginSbomDependency[];
  };
  readonly staticScan: {
    readonly level: PluginScanLevel;
    readonly findings: PluginSecurityFinding[];
    readonly license: 'redistributable' | 'restricted' | 'unknown';
  };
}

export interface DetectedPermissionUse {
  readonly kind: string;
  readonly file: string;
  readonly evidence: string;
}

export interface PluginVerifyResult {
  readonly ok: boolean;
  readonly pluginId: string;
  readonly version: string;
  readonly card: PluginCard;
  readonly proof: PluginProofBundle;
  readonly declaredPermissions: string[];
  readonly detectedCodeUses: DetectedPermissionUse[];
  readonly undeclaredUses: DetectedPermissionUse[];
  readonly unusedDeclarations: string[];
  readonly sandboxDryRun: {
    readonly ok: boolean;
    readonly checkedCapabilities: string[];
    readonly deniedCalls: Array<{ readonly kind: string; readonly reason: string }>;
    readonly errors: string[];
  };
  readonly reasons: string[];
}

export interface PluginSelfTestCase {
  readonly id: string;
  readonly capability: string;
  readonly ok: boolean;
  readonly detail: string;
  readonly durationMs: number;
}

export interface PluginSelfTestResult {
  readonly ok: boolean;
  readonly pluginId: string;
  readonly version: string;
  readonly passed: number;
  readonly failed: number;
  readonly cases: PluginSelfTestCase[];
}

export interface PermissionEscalationItem {
  readonly kind: string;
  readonly change: 'added' | 'widened';
  readonly previousScope: string[];
  readonly nextScope: string[];
}

export interface PermissionUpdateDiff {
  readonly pluginId: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly escalated: boolean;
  readonly approvalRequired: boolean;
  readonly addedPermissions: PermissionEscalationItem[];
  readonly widenedPermissions: PermissionEscalationItem[];
  readonly unchangedPermissions: string[];
  readonly highlightBanner: string;
}

export interface PluginInspectOptions {
  readonly market?: string;
  readonly installedAt?: string;
  readonly trustStore?: PluginTrustStore;
  readonly trustScope?: PluginTrustScope;
  readonly trustedKeys?: readonly PluginTrustedKey[];
  readonly requireSignature?: boolean;
}

interface RawManifestExtra {
  publisher?: string;
  author?: string | { name?: string };
  registrar?: string;
  signature?: { algorithm?: string; keyId?: string; value?: string; signature?: string } | string;
  provenance?: { repo?: string; commit?: string; builtAt?: string; source?: string };
  changelog?: Array<{ version?: string; summary?: string }>;
  selfTests?: Array<{
    id?: string;
    capability?: string;
    input?: Record<string, unknown>;
    expectContains?: string;
    expectKeys?: string[];
  }>;
}

function readRawJson(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readRawManifestExtra(dir: string): RawManifestExtra {
  const raw = readRawJson(join(dir, 'plugin.json')) ?? readRawJson(join(dir, '.claude-plugin', 'plugin.json'));
  return (raw ?? {}) as RawManifestExtra;
}

function capabilityScope(cap: PluginCapability): string[] {
  const values: string[] = [];
  if ('hosts' in cap && Array.isArray(cap.hosts)) values.push(...cap.hosts.map(String));
  if ('host' in cap && typeof cap.host === 'string') values.push(cap.host);
  if ('roots' in cap && Array.isArray(cap.roots)) values.push(...cap.roots.map(String));
  if ('commands' in cap && Array.isArray(cap.commands)) values.push(...cap.commands.map(String));
  if ('command' in cap && typeof cap.command === 'string') values.push(cap.command);
  return [...new Set(values)].sort();
}

function canonicalPermissionFamily(kind: string): string {
  if (kind === 'network' || kind.startsWith('network:')) return 'network';
  if (kind === 'process:spawn' || kind === 'process:exec') return 'process';
  if (kind === 'clipboard' || kind.startsWith('clipboard:')) return 'clipboard';
  return kind;
}

function walkPluginFiles(dir: string): Array<{ rel: string; abs: string; size: number; bytes: Buffer }> {
  const out: Array<{ rel: string; abs: string; size: number; bytes: Buffer }> = [];
  const visit = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = join(folder, entry.name);
      const rel = relative(dir, abs).replaceAll('\\', '/');
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        visit(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const size = statSync(abs).size;
      const bytes = readFileSync(abs);
      out.push({ rel, abs, size, bytes });
    }
  };
  visit(dir);
  return out;
}

function parseChangelog(dir: string, extra: RawManifestExtra): PluginChangelogEntry[] {
  if (Array.isArray(extra.changelog) && extra.changelog.length > 0) {
    return extra.changelog
      .filter((item): item is { version: string; summary: string } =>
        typeof item?.version === 'string' && typeof item?.summary === 'string')
      .map((item) => ({ version: item.version.trim(), summary: item.summary.trim() }));
  }
  const mdPath = join(dir, 'CHANGELOG.md');
  if (!existsSync(mdPath)) return [];
  const raw = readFileSync(mdPath, 'utf8');
  const entries: PluginChangelogEntry[] = [];
  let currentVersion: string | null = null;
  let lines: string[] = [];
  const flush = (): void => {
    if (currentVersion) {
      entries.push({ version: currentVersion, summary: lines.join(' ').trim() || 'release' });
    }
    currentVersion = null;
    lines = [];
  };
  for (const line of raw.split(/\r?\n/)) {
    const heading = /^##\s+\[?([0-9]+\.[0-9]+\.[0-9]+[^\s\]]*)\]?/.exec(line.trim());
    if (heading) {
      flush();
      currentVersion = heading[1]!;
      continue;
    }
    if (currentVersion && line.trim()) {
      lines.push(line.trim().replace(/^[-*]\s+/, ''));
    }
  }
  flush();
  return entries;
}

function canonicalSignedDigest(dir: string): string {
  const hash = createHash('sha256');
  for (const file of walkPluginFiles(dir)) {
    if (file.rel === 'plugin.sig.json') continue;
    hash.update(file.rel).update('\0').update(String(file.bytes.length)).update('\0').update(file.bytes);
  }
  return hash.digest('hex');
}

function verifySignature(
  dir: string,
  extra: RawManifestExtra,
  trustedKeys: readonly PluginTrustedKey[],
): PluginSignatureInfo {
  const sidecar = readRawJson(join(dir, 'plugin.sig.json'));
  const rawSig = sidecar ?? (typeof extra.signature === 'object' && extra.signature ? extra.signature : null);
  const sigValue = typeof rawSig?.value === 'string'
    ? rawSig.value.trim()
    : typeof rawSig?.signature === 'string'
      ? rawSig.signature.trim()
      : typeof extra.signature === 'string'
        ? extra.signature.trim()
        : '';
  const keyId = typeof rawSig?.keyId === 'string' ? rawSig.keyId.trim() : null;
  if (!sigValue) {
    return { signed: false, algorithm: 'none', keyId: null, status: 'unsigned', detail: 'no signature attached' };
  }
  if (!keyId) {
    return { signed: true, algorithm: 'ed25519', keyId: null, status: 'invalid', detail: 'signature missing keyId' };
  }
  const key = trustedKeys.find((candidate) => candidate.keyId === keyId);
  if (!key) {
    return { signed: true, algorithm: 'ed25519', keyId, status: 'invalid', detail: `untrusted signing key ${keyId}` };
  }
  try {
    const signedDigest = canonicalSignedDigest(dir);
    const payload = Buffer.from(`elanous-plugin-integrity@1:${signedDigest}`, 'utf8');
    const sigBytes = Buffer.from(sigValue, 'base64');
    const ok = cryptoVerify(null, payload, key.publicKey, sigBytes);
    return ok
      ? { signed: true, algorithm: 'ed25519', keyId, status: 'verified', detail: `verified by ${keyId}` }
      : { signed: true, algorithm: 'ed25519', keyId, status: 'invalid', detail: 'signature digest mismatch' };
  } catch (error) {
    return {
      signed: true,
      algorithm: 'ed25519',
      keyId,
      status: 'invalid',
      detail: error instanceof Error ? error.message : 'signature verification failed',
    };
  }
}

/** Computes the canonical payload bytes signed in `plugin.sig.json` (all package files excluding `plugin.sig.json`). */
export function pluginSignaturePayload(dir: string): Buffer {
  return Buffer.from(`elanous-plugin-integrity@1:${canonicalSignedDigest(resolve(dir))}`, 'utf8');
}

function publisherOf(extra: RawManifestExtra): string {
  if (typeof extra.registrar === 'string' && extra.registrar.trim()) return extra.registrar.trim();
  if (typeof extra.publisher === 'string' && extra.publisher.trim()) return extra.publisher.trim();
  if (typeof extra.author === 'string' && extra.author.trim()) return extra.author.trim();
  if (extra.author && typeof extra.author === 'object' && typeof extra.author.name === 'string' && extra.author.name.trim()) {
    return extra.author.name.trim();
  }
  return 'unknown';
}

/** Builds a human- and machine-readable Plugin Card for a local or installed plugin directory. */
export function buildPluginCard(dir: string, opts: PluginInspectOptions = {}): PluginCard {
  const resolvedDir = resolve(dir);
  const loaded = loadPluginManifestFromDir(resolvedDir, { allowClaudeManifest: true, knownPacks: knownPackIds() });
  const manifest = loaded.manifest;
  const extra = readRawManifestExtra(resolvedDir);
  const security = inspectPluginSecurity(resolvedDir);
  const signature = verifySignature(resolvedDir, extra, opts.trustedKeys ?? []);
  const trustScope: PluginTrustScope = opts.trustScope ?? 'user';
  const trusted = opts.trustStore ? opts.trustStore.isTrusted(manifest.id, trustScope) : false;

  const contributes = manifest.contributes ?? {};
  const pluginDeps = (manifest.dependencies?.plugins ?? []).map((dep) =>
    typeof dep === 'string' ? dep : `${dep.id}${dep.version ? `@${dep.version}` : ''}${dep.optional ? ' (optional)' : ''}`);
  const runtimeDeps = (manifest.dependencies?.runtime ?? []).map((rt) => `${rt.kind}:${rt.project}`);

  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description ?? '',
    ...(manifest.studio ? { studio: manifest.studio } : {}),
    capabilities: {
      commands: (contributes.commands ?? []).map((c) => c.name),
      aiTools: (contributes.aiTools ?? []).map((t) => t.name),
      skills: (contributes.skills ?? []).map((s) => s.name ?? s.id ?? '').filter(Boolean),
      agents: (contributes.agents ?? []).map((a) => a.name ?? a.id ?? '').filter(Boolean),
      nodes: [...(contributes.nodes ?? [])],
      workflows: (contributes.workflows ?? []).map((w) => w.id),
      routes: (contributes.routes ?? []).map((r) => r.id),
      hooks: (contributes.hooks ?? []).map((h) => h.id),
    },
    permissions: (manifest.capabilities ?? []).map((cap) => ({
      kind: cap.kind,
      scope: capabilityScope(cap),
    })),
    triggers: {
      activationEvents: [...(manifest.activationEvents ?? [])],
      routeAliases: (contributes.routes ?? []).flatMap((r) => r.aliases ?? []),
      hookEvents: (contributes.hooks ?? []).map((h) => h.event),
      toolTriggers: (contributes.aiTools ?? []).flatMap((t) => t.route?.triggers ?? []),
    },
    dependencies: {
      plugins: pluginDeps,
      widgets: [...(manifest.dependencies?.widgets ?? [])],
      runtime: runtimeDeps,
    },
    registrar: {
      publisher: publisherOf(extra),
      market: opts.market ?? 'local',
    },
    trust: {
      source: manifest.source ?? 'installed',
      scope: trustScope,
      trusted,
      scanLevel: security.scan,
    },
    signature,
    changelog: parseChangelog(resolvedDir, extra),
  };
}

/** Builds a verifiable Proof Bundle (SHA-256 digests, Ed25519 signature, provenance, SBOM, static scan). */
export function buildPluginProofBundle(dir: string, opts: PluginInspectOptions = {}): PluginProofBundle {
  const resolvedDir = resolve(dir);
  const manifest = loadPluginManifestFromDir(resolvedDir, { allowClaudeManifest: true, knownPacks: knownPackIds() }).manifest;
  const extra = readRawManifestExtra(resolvedDir);
  const provenanceSidecar = readRawJson(join(resolvedDir, 'provenance.json'));
  const security = inspectPluginSecurity(resolvedDir);
  const signature = verifySignature(resolvedDir, extra, opts.trustedKeys ?? []);
  const files = walkPluginFiles(resolvedDir);

  const fileDigests: Record<string, string> = {};
  let totalBytes = 0;
  for (const file of files) {
    totalBytes += file.size;
    fileDigests[file.rel] = createHash('sha256').update(file.bytes).digest('hex');
  }

  const dependencies: PluginSbomDependency[] = [];
  for (const dep of manifest.dependencies?.plugins ?? []) {
    if (typeof dep === 'string') {
      const [name, version] = dep.split('@');
      dependencies.push({ kind: 'plugin', name: name!, ...(version ? { version } : {}) });
    } else {
      dependencies.push({ kind: 'plugin', name: dep.id, ...(dep.version ? { version: dep.version } : {}) });
    }
  }
  for (const rt of manifest.dependencies?.runtime ?? []) {
    dependencies.push({ kind: 'runtime', name: `${rt.kind}:${rt.project}` });
  }
  const pkgJson = readRawJson(join(resolvedDir, 'package.json'));
  if (pkgJson && pkgJson.dependencies && typeof pkgJson.dependencies === 'object' && !Array.isArray(pkgJson.dependencies)) {
    for (const [name, version] of Object.entries(pkgJson.dependencies as Record<string, unknown>)) {
      if (typeof version === 'string') dependencies.push({ kind: 'npm', name, version });
    }
  }

  const provSource = provenanceSidecar ?? extra.provenance ?? {};
  const strOrUndef = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

  return {
    schemaVersion: 'plugin-proof-bundle@1',
    pluginId: manifest.id,
    version: manifest.version,
    integrity: {
      algorithm: 'sha256',
      digest: security.integrity,
      fileDigests,
    },
    signature,
    provenance: {
      source: strOrUndef((provSource as Record<string, unknown>).source) ?? manifest.source ?? 'installed',
      market: opts.market ?? 'local',
      ...(strOrUndef((provSource as Record<string, unknown>).repo) ? { repo: strOrUndef((provSource as Record<string, unknown>).repo) } : {}),
      ...(strOrUndef((provSource as Record<string, unknown>).commit) ? { commit: strOrUndef((provSource as Record<string, unknown>).commit) } : {}),
      ...(strOrUndef((provSource as Record<string, unknown>).builtAt) ? { builtAt: strOrUndef((provSource as Record<string, unknown>).builtAt) } : {}),
      ...(opts.installedAt ? { installedAt: opts.installedAt } : {}),
    },
    sbom: {
      format: 'elanous-sbom@1',
      fileCount: files.length,
      totalBytes,
      dependencies,
    },
    staticScan: {
      level: security.scan,
      findings: security.findings,
      license: security.license,
    },
  };
}

const CODE_PERMISSION_PATTERNS: ReadonlyArray<{ kind: string; pattern: RegExp; label: string }> = [
  { kind: 'network:fetch', pattern: /\b(?:fetch\s*\(|https?\.request\s*\(|new\s+WebSocket\s*\(|from\s+['"]node:https?['"])/u, label: 'network call' },
  { kind: 'process:spawn', pattern: /\b(?:Bun\.spawn(?:Sync)?\s*\(|child_process\b|spawnSync\s*\(|execSync\s*\(|execFile(?:Sync)?\s*\()/u, label: 'process execution' },
  { kind: 'fs:write', pattern: /\b(?:writeFile(?:Sync)?\s*\(|appendFile(?:Sync)?\s*\(|rmSync\s*\(|unlink(?:Sync)?\s*\(|mkdir(?:Sync)?\s*\(|rename(?:Sync)?\s*\(|Bun\.write\s*\()/u, label: 'filesystem write' },
  { kind: 'fs:read', pattern: /\b(?:readFile(?:Sync)?\s*\(|readdir(?:Sync)?\s*\(|createReadStream\s*\(|Bun\.file\s*\()/u, label: 'filesystem read' },
  { kind: 'clipboard:write', pattern: /\b(?:pbcopy|navigator\.clipboard\.write)/u, label: 'clipboard write' },
  { kind: 'clipboard:read', pattern: /\b(?:pbpaste|navigator\.clipboard\.read)/u, label: 'clipboard read' },
];

/** Scans non-test source files inside a plugin package for concrete API uses that require declared permissions. */
export function detectCodePermissionUses(dir: string): DetectedPermissionUse[] {
  const resolvedDir = resolve(dir);
  const files = walkPluginFiles(resolvedDir);
  const uses: DetectedPermissionUse[] = [];
  for (const file of files) {
    if (!/\.[cm]?[jt]sx?$/.test(file.rel)) continue;
    if (/(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file.rel)) continue;
    if (file.bytes.includes(0)) continue;
    const text = file.bytes.toString('utf8');
    // Strip single-line and block comments so comment text does not create false positives.
    const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const rule of CODE_PERMISSION_PATTERNS) {
      const match = rule.pattern.exec(stripped);
      if (match) {
        uses.push({ kind: rule.kind, file: file.rel, evidence: `${rule.label} (${match[0].trim()})` });
      }
    }
  }
  return uses;
}

/** Verifies a plugin package: declared permissions vs code usage, static scan, signature check, and sandbox policy dry-run. */
export function verifyPluginPackage(dir: string, opts: PluginInspectOptions = {}): PluginVerifyResult {
  const resolvedDir = resolve(dir);
  const loaded = loadPluginManifestFromDir(resolvedDir, { allowClaudeManifest: true, knownPacks: knownPackIds() });
  const manifest = loaded.manifest;
  const card = buildPluginCard(resolvedDir, opts);
  const proof = buildPluginProofBundle(resolvedDir, opts);
  const declaredPermissions = [...new Set((manifest.capabilities ?? []).map((cap) => cap.kind))].sort();
  const declaredFamilies = new Set(declaredPermissions.map(canonicalPermissionFamily));
  const detectedCodeUses = detectCodePermissionUses(resolvedDir);

  const undeclaredUses = detectedCodeUses.filter((use) => {
    const exact = declaredPermissions.includes(use.kind);
    const family = declaredFamilies.has(canonicalPermissionFamily(use.kind));
    if (use.kind === 'fs:read' || use.kind === 'fs:write') return !exact;
    return !exact && !family;
  });

  const usedFamilies = new Set(detectedCodeUses.map((u) => canonicalPermissionFamily(u.kind)));
  const usedKinds = new Set(detectedCodeUses.map((u) => u.kind));
  const unusedDeclarations = declaredPermissions.filter((kind) => {
    if (kind === 'fs:read' || kind === 'fs:write') return !usedKinds.has(kind);
    return !usedKinds.has(kind) && !usedFamilies.has(canonicalPermissionFamily(kind));
  });

  // Sandbox dry-run: exercise PluginCapabilityPolicy against every detected code use in 'installed' mode
  const policy = new PluginCapabilityPolicy({ userTrusted: true, workspaceTrusted: false });
  const ctx = {
    pluginId: manifest.id,
    source: 'installed' as const,
    capabilities: manifest.capabilities ?? [],
    userTrusted: true,
    workspaceTrusted: false,
  };
  const checkedCapabilities: string[] = [];
  const deniedCalls: Array<{ kind: string; reason: string }> = [];
  const dryRunErrors: string[] = [];

  for (const use of detectedCodeUses) {
    checkedCapabilities.push(use.kind);
    let decision: { ok: true } | { ok: false; reason: string } = { ok: true };
    if (use.kind === 'network:fetch') {
      const cap = (manifest.capabilities ?? []).find((c) => c.kind === 'network' || c.kind === 'network:fetch');
      const host = cap ? capabilityScope(cap)[0] ?? 'example.com' : 'example.com';
      decision = policy.canNetwork(ctx, `https://${host.replace(/^\*\./, 'sub.')}/dry-run`);
    } else if (use.kind === 'process:spawn') {
      const cap = (manifest.capabilities ?? []).find((c) => c.kind === 'process:spawn' || c.kind === 'process:exec');
      const cmd = cap ? capabilityScope(cap)[0] ?? 'echo' : 'echo';
      decision = policy.canSpawnProcess(ctx, { command: cmd } as never);
    } else if (use.kind === 'fs:read') {
      const cap = (manifest.capabilities ?? []).find((c) => c.kind === 'fs:read');
      const root = cap ? capabilityScope(cap)[0] ?? resolvedDir : resolvedDir;
      decision = policy.canReadFile(ctx, join(root, 'dry-run.txt'));
    } else if (use.kind === 'fs:write') {
      const cap = (manifest.capabilities ?? []).find((c) => c.kind === 'fs:write');
      const root = cap ? capabilityScope(cap)[0] ?? resolvedDir : resolvedDir;
      decision = policy.canWriteFile(ctx, join(root, 'dry-run.txt'));
    } else if (use.kind === 'clipboard:read') {
      decision = policy.canClipboard(ctx, 'read');
    } else if (use.kind === 'clipboard:write') {
      decision = policy.canClipboard(ctx, 'write');
    }
    if (!decision.ok) {
      deniedCalls.push({ kind: use.kind, reason: decision.reason });
    }
  }

  const entryPath = join(resolvedDir, manifest.main);
  if (manifest.main && !existsSync(entryPath) && !isDeclarationOnlyStudio(loaded, false)) {
    dryRunErrors.push(`declared entrypoint missing: ${manifest.main}`);
  }

  const reasons: string[] = [];
  if (proof.staticScan.level === 'dangerous') {
    reasons.push(`static-scan-dangerous: ${proof.staticScan.findings.filter((f) => f.level === 'dangerous').map((f) => f.code).join(', ')}`);
  }
  if (undeclaredUses.length > 0) {
    reasons.push(`undeclared-permissions: ${[...new Set(undeclaredUses.map((u) => u.kind))].join(', ')}`);
  }
  if (proof.signature.status === 'invalid') {
    reasons.push(`invalid-signature: ${proof.signature.detail}`);
  }
  if (opts.requireSignature && proof.signature.status !== 'verified') {
    reasons.push(`signature-required: ${proof.signature.status}`);
  }
  if (deniedCalls.length > 0) {
    reasons.push(`sandbox-dry-run-denied: ${deniedCalls.map((d) => d.kind).join(', ')}`);
  }
  if (dryRunErrors.length > 0) {
    reasons.push(...dryRunErrors);
  }

  const sandboxOk = deniedCalls.length === 0 && dryRunErrors.length === 0 && proof.staticScan.level !== 'dangerous';
  return {
    ok: reasons.length === 0,
    pluginId: manifest.id,
    version: manifest.version,
    card,
    proof,
    declaredPermissions,
    detectedCodeUses,
    undeclaredUses,
    unusedDeclarations,
    sandboxDryRun: {
      ok: sandboxOk,
      checkedCapabilities: [...new Set(checkedCapabilities)],
      deniedCalls,
      errors: dryRunErrors,
    },
    reasons,
  };
}

/** Runs plugin capability self-tests: structural contribution checks plus declared self-test demonstration cases. */
export async function runPluginSelfTest(
  dir: string,
  opts: {
    readonly runner?: (capability: string, input: Record<string, unknown>) => Promise<unknown> | unknown;
  } = {},
): Promise<PluginSelfTestResult> {
  const resolvedDir = resolve(dir);
  const loaded = loadPluginManifestFromDir(resolvedDir, { allowClaudeManifest: true, knownPacks: knownPackIds() });
  const manifest = loaded.manifest;
  const extra = readRawManifestExtra(resolvedDir);
  const cases: PluginSelfTestCase[] = [];

  // 1. Entrypoint presence check
  const t0 = Date.now();
  const mainExists = Boolean(manifest.main && existsSync(join(resolvedDir, manifest.main)));
  const studioOnly = isDeclarationOnlyStudio(loaded, mainExists);
  cases.push({
    id: studioOnly ? 'studio-declared' : 'entrypoint-present',
    capability: studioOnly ? 'manifest.studio' : 'manifest.main',
    ok: mainExists || studioOnly,
    detail: mainExists ? `found ${manifest.main}` : studioOnly ? `studio ${manifest.studio!.id} declared without code` : `missing entrypoint ${manifest.main}`,
    durationMs: Date.now() - t0,
  });

  // 2. Declared asset path checks (nodes / graphs)
  for (const rel of [...(manifest.contributes.nodes ?? []), ...(manifest.contributes.graphs ?? [])]) {
    const start = Date.now();
    const exists = existsSync(join(resolvedDir, rel));
    cases.push({
      id: `asset:${rel}`,
      capability: 'contributes.asset',
      ok: exists,
      detail: exists ? `asset readable: ${rel}` : `declared asset missing: ${rel}`,
      durationMs: Date.now() - start,
    });
  }

  // 3. Declared self-test demonstration cases (from `self-test.json` or `plugin.json` `selfTests`)
  const sidecar = readRawJson(join(resolvedDir, 'self-test.json'));
  const declaredCases = Array.isArray(sidecar?.cases)
    ? (sidecar.cases as RawManifestExtra['selfTests'])
    : extra.selfTests;

  for (const spec of declaredCases ?? []) {
    if (!spec || typeof spec.id !== 'string' || typeof spec.capability !== 'string') continue;
    const start = Date.now();
    try {
      const output = opts.runner
        ? await opts.runner(spec.capability, spec.input ?? {})
        : await runDeclaredSelfTestFromEntry(resolvedDir, manifest, spec.capability, spec.input ?? {});
      const serialized = typeof output === 'string' ? output : JSON.stringify(output ?? '');
      let ok = true;
      let detail = 'capability demonstration succeeded';
      if (typeof spec.expectContains === 'string' && !serialized.includes(spec.expectContains)) {
        ok = false;
        detail = `output missing expected text "${spec.expectContains}"`;
      }
      if (ok && Array.isArray(spec.expectKeys) && spec.expectKeys.length > 0) {
        const obj = output && typeof output === 'object' && !Array.isArray(output)
          ? (output as Record<string, unknown>)
          : null;
        const missing = spec.expectKeys.filter((key) => !obj || !(key in obj));
        if (missing.length > 0) {
          ok = false;
          detail = `output missing expected keys: ${missing.join(', ')}`;
        }
      }
      cases.push({ id: spec.id, capability: spec.capability, ok, detail, durationMs: Date.now() - start });
    } catch (error) {
      cases.push({
        id: spec.id,
        capability: spec.capability,
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - start,
      });
    }
  }

  const passed = cases.filter((c) => c.ok).length;
  const failed = cases.length - passed;
  return {
    ok: failed === 0 && cases.length > 0,
    pluginId: manifest.id,
    version: manifest.version,
    passed,
    failed,
    cases,
  };
}

async function runDeclaredSelfTestFromEntry(
  resolvedDir: string,
  manifest: PluginManifest,
  capability: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  const security = inspectPluginSecurity(resolvedDir);
  if (security.scan === 'dangerous') {
    throw new Error('self-test refused: plugin static scan is dangerous');
  }
  const entry = join(resolvedDir, manifest.main);
  if (!existsSync(entry)) throw new Error(`missing entrypoint: ${manifest.main}`);
  const mod = (await import(entry)) as {
    selfTest?: (cap: string, input: Record<string, unknown>) => unknown;
    default?: { selfTest?: (cap: string, input: Record<string, unknown>) => unknown };
  };
  const fn = typeof mod.selfTest === 'function' ? mod.selfTest : mod.default?.selfTest;
  if (typeof fn !== 'function') {
    throw new Error(`entrypoint ${manifest.main} does not export selfTest(capability, input)`);
  }
  return await fn(capability, input);
}

/** Compares permissions between an installed version and an incoming update, highlighting any escalation. */
export function comparePluginPermissionUpdate(
  previous: Pick<PluginManifest, 'id' | 'version' | 'capabilities'>,
  next: Pick<PluginManifest, 'id' | 'version' | 'capabilities'>,
): PermissionUpdateDiff {
  const prevByKind = new Map<string, Set<string>>();
  for (const cap of previous.capabilities ?? []) {
    const existing = prevByKind.get(cap.kind) ?? new Set<string>();
    for (const s of capabilityScope(cap)) existing.add(s);
    prevByKind.set(cap.kind, existing);
  }
  const nextByKind = new Map<string, Set<string>>();
  for (const cap of next.capabilities ?? []) {
    const existing = nextByKind.get(cap.kind) ?? new Set<string>();
    for (const s of capabilityScope(cap)) existing.add(s);
    nextByKind.set(cap.kind, existing);
  }

  const addedPermissions: PermissionEscalationItem[] = [];
  const widenedPermissions: PermissionEscalationItem[] = [];
  const unchangedPermissions: string[] = [];

  for (const [kind, nextScopes] of [...nextByKind.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const prevScopes = prevByKind.get(kind);
    const nextList = [...nextScopes].sort();
    if (!prevScopes) {
      addedPermissions.push({ kind, change: 'added', previousScope: [], nextScope: nextList });
      continue;
    }
    const prevList = [...prevScopes].sort();
    const prevUnbounded = prevList.length === 0 || prevList.includes('*');
    const nextUnbounded = nextList.length === 0 || nextList.includes('*');
    const hasNewScope = nextList.some((s) => !prevScopes.has(s));
    if ((!prevUnbounded && nextUnbounded) || (!prevUnbounded && hasNewScope)) {
      widenedPermissions.push({ kind, change: 'widened', previousScope: prevList, nextScope: nextList });
    } else {
      unchangedPermissions.push(kind);
    }
  }

  const escalated = addedPermissions.length > 0 || widenedPermissions.length > 0;
  const highlights = [
    ...addedPermissions.map((item) => `+ NEW ${item.kind}${item.nextScope.length ? ` (${item.nextScope.join(', ')})` : ''}`),
    ...widenedPermissions.map((item) =>
      `^ WIDENED ${item.kind}: [${item.previousScope.join(', ') || '*'}] -> [${item.nextScope.join(', ') || '*'}]`),
  ];
  const highlightBanner = escalated
    ? `[PERMISSION ESCALATION] ${next.id} ${previous.version} -> ${next.version} requires explicit approval:\n${highlights.join('\n')}`
    : `${next.id} ${previous.version} -> ${next.version}: no permission escalation`;

  return {
    pluginId: next.id,
    fromVersion: previous.version,
    toVersion: next.version,
    escalated,
    approvalRequired: escalated,
    addedPermissions,
    widenedPermissions,
    unchangedPermissions,
    highlightBanner,
  };
}

/** Fail-closed gate for plugin permission escalation updates. */
export function approvePermissionEscalation(
  diff: PermissionUpdateDiff,
  approved: boolean,
): { readonly ok: true; readonly reason: 'no-escalation' | 'approved' } | { readonly ok: false; readonly reason: 'escalation-approval-required'; readonly banner: string } {
  if (!diff.escalated) return { ok: true, reason: 'no-escalation' };
  if (approved) return { ok: true, reason: 'approved' };
  return { ok: false, reason: 'escalation-approval-required', banner: diff.highlightBanner };
}
