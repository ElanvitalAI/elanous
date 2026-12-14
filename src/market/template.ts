import { dlopen, FFIType } from 'bun:ffi';
import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { valid as validSemver } from 'semver';
import { parse as parseYaml } from 'yaml';

import { GRAPH_LAYOUT_API_VERSION, parseGraphLayoutYaml } from '../graph-v2/layout-file.js';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { validateGraphV2AgainstSchema } from '../graph-v2/schema.js';
import { lintAgentYaml } from '../loop-agent/v3/agent-yaml.js';
import { generateIndexKeyPair, signIndex, verifyIndex, type MarketplaceIndex } from './signed-index.js';
import { packDirDeterministic } from './tgz.js';

/**
 * TEMPLATE-BUNDLE MARKET — publish a template bundle (graph.yaml v2 ⊕ graph.layout.yaml ⊕ agent.yaml) as one
 * deterministic marketplace artifact and install it into another universe.
 *
 * The artifact is a `packDirDeterministic` tarball under `<outDir>/templates/<name>/<version>/<sha256>.tgz`;
 * the catalog `templates.json` (+ `templates.sig`, ed25519 via signed-index) is verified fail-closed at install.
 * The graph hash is sha256 over the shipped graph.yaml v2 content, so byte-identical install is provable.
 * A template naming a provider the target universe does not have never installs silently: it returns the
 * missing-provider card instead.
 */

export const TEMPLATE_GRAPH_FILE = 'graph.yaml';
export const TEMPLATE_LAYOUT_FILE = 'graph.layout.yaml';
export const TEMPLATE_AGENT_FILE = 'agent.yaml';
const TEMPLATE_FILES = [TEMPLATE_AGENT_FILE, TEMPLATE_LAYOUT_FILE, TEMPLATE_GRAPH_FILE] as const;

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** Sibling files an agent.yaml may reference (soul · know-how · pack); flat names only. */
const AGENT_SIBLING_FILES = ['soul.md', 'knowhow.md', 'pack.yaml'] as const;

function readTemplateFile(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`Expected a regular template file: ${path}`);
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}
const isTemplateVersion = (version: string): boolean =>
  /^[0-9]/.test(version) && version.trim() === version && validSemver(version) !== null;
const SHA256_HEX = /^[a-fA-F0-9]{64}$/;

export type TemplateMarketKey = ReturnType<typeof generateIndexKeyPair>;

export interface TemplateArtifact {
  readonly sha256: string;
  readonly bytes: number;
  readonly key: string;
}

export interface TemplateCatalogEntry {
  readonly name: string;
  readonly version: string;
  readonly artifact: TemplateArtifact;
  readonly graphHash: string;
  readonly providers: readonly string[];
}

interface TemplateMarketCatalog extends MarketplaceIndex {
  readonly templates: readonly TemplateCatalogEntry[];
}

export interface PublishedTemplate {
  readonly name: string;
  readonly version: string;
  readonly graphHash: string;
  readonly artifact: TemplateArtifact;
  readonly providers: readonly string[];
}

export interface MissingProviderCard {
  readonly kind: 'missing-provider';
  readonly template: string;
  readonly version: string;
  readonly providers: readonly string[];
  readonly message: string;
}

export type TemplateInstallResult =
  | {
    readonly ok: true;
    readonly name: string;
    readonly version: string;
    readonly graphHash: string;
    readonly installed: { readonly graph: string; readonly layout: string; readonly agent: string };
    /** True when the identical template was already there (nothing was written). */
    readonly alreadyInstalled: boolean;
  }
  | { readonly ok: false; readonly reason: 'missing-provider'; readonly missingProviders: readonly string[]; readonly card: MissingProviderCard };

const sha256hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Provider ids a template names anywhere in its graph or agent documents (`provider: <id>` / `providers: [<id>…]`). */
function collectProviderRefs(value: unknown, found: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectProviderRefs(item, found);
    return;
  }
  if (!isObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (key === 'provider' && typeof child === 'string' && child.trim()) found.add(child.trim());
    else if (key === 'providers' && Array.isArray(child) && child.every((item) => typeof item === 'string' && item.trim())) {
      for (const item of child) found.add(item.trim());
    } else collectProviderRefs(child, found);
  }
}

/** Provider ids available in a universe: `<universeRoot>/providers.yaml` is a YAML list; absent file = no providers. */
function readUniverseProviders(universeRoot: string): string[] {
  const file = join(universeRoot, 'providers.yaml');
  if (!existsSync(file)) return [];
  const doc: unknown = parseYaml(readFileSync(file, 'utf8'));
  if (!Array.isArray(doc) || !doc.every((id) => typeof id === 'string' && id.trim())) {
    throw new Error('providers.yaml: expected a YAML list of provider ids');
  }
  return doc.map((id) => (id as string).trim());
}

/**
 * The real validators, not an apiVersion peek: graph.yaml goes through the graph-v2 schema validator AND the v2
 * lowering; agent.yaml goes through the loop-agent lint (refs resolved against the shipped sibling files);
 * graph.layout.yaml goes through the layout parser. Returns every problem, empty = valid.
 */
function validateTemplateComponents(components: Readonly<Record<string, string>>): string[] {
  const problems: string[] = [];
  const graph = components[TEMPLATE_GRAPH_FILE] ?? '';
  const schema = validateGraphV2AgainstSchema(graph);
  for (const issue of schema.issues) problems.push(`${TEMPLATE_GRAPH_FILE}: ${issue.path}: ${issue.message}`);
  if (schema.ok) {
    for (const issue of lowerGraphV2(graph, { label: TEMPLATE_GRAPH_FILE }).errors) problems.push(`${TEMPLATE_GRAPH_FILE}: ${issue.path}: ${issue.message}`);
  }
  try { parseGraphLayoutYaml(components[TEMPLATE_LAYOUT_FILE] ?? ''); }
  catch (error) { problems.push(`${TEMPLATE_LAYOUT_FILE}: ${error instanceof Error ? error.message : String(error)}`); }
  const scratch = mkdtempSync(join(tmpdir(), 'template-lint-'));
  try {
    for (const file of [TEMPLATE_AGENT_FILE, ...AGENT_SIBLING_FILES]) {
      const text = components[file];
      if (text !== undefined) writeFileSync(join(scratch, file), text);
    }
    const lint = lintAgentYaml(components[TEMPLATE_AGENT_FILE] ?? '', scratch, { overlayPath: false });
    for (const message of lint.errors) problems.push(`${TEMPLATE_AGENT_FILE}: ${message}`);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  return problems;
}

function parseObject(text: string, file: string): Record<string, unknown> {
  const doc: unknown = parseYaml(text);
  if (!isObject(doc)) throw new Error(`template ${file}: expected a YAML object`);
  return doc;
}

function providersOf(components: Readonly<Record<string, string>>): string[] {
  const found = new Set<string>();
  collectProviderRefs(parseObject(components[TEMPLATE_GRAPH_FILE] ?? '', TEMPLATE_GRAPH_FILE), found);
  collectProviderRefs(parseObject(components[TEMPLATE_AGENT_FILE] ?? '', TEMPLATE_AGENT_FILE), found);
  return [...found].sort();
}

/** Read the template dir (three contract files ⊕ allowed agent siblings) and validate it with the real validators. */
function readTemplateComponents(templateDir: string): { files: Record<string, string>; graph: string; providers: string[] } {
  for (let dir = resolve(templateDir); dir !== dirname(dir); dir = dirname(dir)) {
    if (!lstatSync(dir).isDirectory()) throw new Error(`Expected a real template directory: ${dir}`);
  }
  const files: Record<string, string> = {};
  for (const file of TEMPLATE_FILES) {
    const path = join(templateDir, file);
    if (!existsSync(path)) throw new Error(`template bundle is missing ${file}: ${templateDir}`);
    files[file] = readTemplateFile(path);
  }
  for (const file of AGENT_SIBLING_FILES) {
    const path = join(templateDir, file);
    if (existsSync(path)) files[file] = readTemplateFile(path);
  }
  const problems = validateTemplateComponents(files);
  if (problems.length > 0) throw new Error(`template rejected by validators:\n${problems.join('\n')}`);
  return { files, graph: files[TEMPLATE_GRAPH_FILE]!, providers: providersOf(files) };
}

/** Minimal ustar reader for the deterministic tarballs packDirDeterministic writes (integrity is the outer sha256 gate). */
function readTarFiles(gzip: Uint8Array): Map<string, Buffer> {
  const tar = gunzipSync(gzip);
  const files = new Map<string, Buffer>();
  let offset = 0;
  const string = (start: number, end: number): string => tar.subarray(offset + start, offset + end).toString('utf8').replace(/\0[\s\S]*$/, '');
  for (; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      if (tar.subarray(offset).every((byte) => byte === 0)) return files;
      throw new Error('Template artifact contains data after its end marker');
    }
    const name = string(0, 100);
    const prefix = string(345, 500);
    const sizeField = string(124, 136).trim();
    if (!/^[0-7]+$/.test(sizeField)) throw new Error('Template artifact has an invalid entry size');
    const size = parseInt(sizeField, 8);
    const flag = header[156];
    const allowed: readonly string[] = [...TEMPLATE_FILES, ...AGENT_SIBLING_FILES];
    if (prefix || !allowed.includes(name) || files.has(name) || (flag !== 0x30 && flag !== 0x00)) {
      throw new Error(`Template artifact has an unexpected entry: ${name}`);
    }
    offset += 512;
    const next = offset + Math.ceil(size / 512) * 512;
    if (!Number.isSafeInteger(size) || next > tar.length) throw new Error('Template artifact has a truncated entry');
    files.set(name, Buffer.from(tar.subarray(offset, offset + size)));
    offset = next;
  }
  throw new Error('Template artifact has no end marker');
}

/** Read + fail-closed verify the signed catalog; null only when the market dir has no catalog yet. */
function readSignedCatalog(marketDir: string, trustedKeys: ReadonlyArray<{ keyId: string; publicKey: string }>): TemplateMarketCatalog | null {
  const catalogPath = join(marketDir, 'templates.json');
  const signaturePath = join(marketDir, 'templates.sig');
  if (!existsSync(catalogPath)) {
    if (existsSync(signaturePath)) throw new Error(`template market is damaged: templates.sig without templates.json (${marketDir})`);
    return null;
  }
  if (!existsSync(signaturePath)) throw new Error(`template market has no catalog signature: templates.sig (${marketDir})`);
  const verified = verifyIndex({
    marketplaceBytes: new Uint8Array(readFileSync(catalogPath)),
    signatureText: readFileSync(signaturePath, 'utf8').trim(),
    trustedKeys,
  });
  if (!verified.ok) throw new Error(`template market catalog rejected: ${verified.reason} (${verified.detail})`);
  return verified.index as TemplateMarketCatalog;
}

function writeCatalog(marketDir: string, catalog: TemplateMarketCatalog, key: TemplateMarketKey): void {
  const bytes = Buffer.from(JSON.stringify(catalog), 'utf8');
  writeFileSync(join(marketDir, 'templates.json'), bytes);
  writeFileSync(join(marketDir, 'templates.sig'), `${signIndex(new Uint8Array(bytes), key.privateKeyPem, key.keyId)}\n`);
}

export function publishTemplateBundle(input: {
  readonly templateDir: string;
  readonly outDir: string;
  readonly name: string;
  readonly version: string;
  readonly market: { readonly name: string; readonly displayName: string };
  readonly key: TemplateMarketKey;
}): PublishedTemplate {
  const { name, version } = input;
  if (!NAME_PATTERN.test(name)) throw new Error(`template name: expected [A-Za-z0-9][A-Za-z0-9._-]* (got ${JSON.stringify(name)})`);
  if (!isTemplateVersion(version)) throw new Error(`template version: expected semver x.y.z (got ${JSON.stringify(version)})`);
  const components = readTemplateComponents(input.templateDir);
  // Pack only the validated files (never stray siblings such as a .env sitting in the template dir).
  const staged = mkdtempSync(join(tmpdir(), 'template-pack-'));
  let artifactBytes: Uint8Array;
  try {
    for (const [file, text] of Object.entries(components.files)) writeFileSync(join(staged, file), text);
    artifactBytes = packDirDeterministic(staged);
  } finally { rmSync(staged, { recursive: true, force: true }); }
  const sha256 = sha256hex(artifactBytes);
  const artifactKey = join('templates', name, version, `${sha256}.tgz`);

  const catalog = readSignedCatalog(input.outDir, [{ keyId: input.key.keyId, publicKey: input.key.publicKey }]);
  const sequence = catalog?.sequence ?? 0;
  if (catalog && (catalog.name !== input.market.name || catalog.interface.displayName !== input.market.displayName)) {
    throw new Error(`template market identity mismatch: ${catalog.name} already lives in ${input.outDir}`);
  }
  const existing = catalog?.templates.find((entry) => entry.name === name && entry.version === version);
  if (existing) {
    if (existing.artifact.sha256 !== sha256) {
      throw new Error(`template ${name}@${version} already published with different content (version-immutable)`);
    }
    return { name, version, graphHash: existing.graphHash, artifact: existing.artifact, providers: existing.providers };
  }

  const entry: TemplateCatalogEntry = {
    name,
    version,
    artifact: { sha256, bytes: artifactBytes.length, key: artifactKey },
    graphHash: sha256hex(Buffer.from(components.graph, 'utf8')),
    providers: components.providers,
  };
  const next: TemplateMarketCatalog = {
    name: input.market.name,
    interface: { displayName: input.market.displayName },
    sequence: sequence + 1,
    generatedAt: new Date().toISOString(),
    plugins: [],
    templates: [...(catalog?.templates ?? []), entry],
  };
  mkdirSync(join(input.outDir, 'templates', name, version), { recursive: true });
  writeFileSync(join(input.outDir, artifactKey), artifactBytes);
  writeCatalog(input.outDir, next, input.key);
  return { name, version, graphHash: entry.graphHash, artifact: entry.artifact, providers: entry.providers };
}

/** Publish the complete staging directory without replacing even an empty destination. */
function renameTemplateExclusive(source: string, target: string): boolean {
  const from = Buffer.from(`${source}\0`);
  const to = Buffer.from(`${target}\0`);
  if (process.platform === 'darwin') {
    const lib = dlopen('/usr/lib/libSystem.B.dylib', {
      renamex_np: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    });
    try {
      const renameExclusive = 0x00000004; // macOS RENAME_EXCL
      return lib.symbols.renamex_np(from, to, renameExclusive) === 0;
    } finally { lib.close(); }
  }
  if (process.platform === 'linux') {
    const currentDirectory = -100; // Linux AT_FDCWD
    const renameNoReplace = 1; // Linux RENAME_NOREPLACE
    const glibc = (() => {
      try {
        return dlopen('libc.so.6', {
          renameat2: { args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
        });
      } catch { return null; }
    })();
    if (glibc) {
      try {
        return glibc.symbols.renameat2(currentDirectory, from, currentDirectory, to, renameNoReplace) === 0;
      } finally { glibc.close(); }
    }
    // musl does not expose renameat2. Its libc exports the generic Linux syscall entry point.
    const linuxAbi = {
      arm64: { loader: 'aarch64', renameat2: 276 },
      x64: { loader: 'x86_64', renameat2: 316 },
    } as const;
    const abi = linuxAbi[process.arch as keyof typeof linuxAbi];
    if (!abi) throw new Error(`Atomic template installation is unavailable on Linux ${process.arch}`);
    const musl = dlopen(`/lib/ld-musl-${abi.loader}.so.1`, {
      syscall: { args: [FFIType.i64, FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i64 },
    });
    try {
      return musl.symbols.syscall(BigInt(abi.renameat2), currentDirectory, from, currentDirectory, to, renameNoReplace) === 0n;
    } finally { musl.close(); }
  }
  throw new Error('Atomic template installation requires macOS or Linux');
}

export function installTemplateBundle(input: {
  readonly marketDir: string;
  readonly name: string;
  readonly version: string;
  readonly universeRoot: string;
  readonly trustedKeys: ReadonlyArray<{ keyId: string; publicKey: string }>;
}): TemplateInstallResult {
  if (!NAME_PATTERN.test(input.name)) throw new Error(`template name: expected [A-Za-z0-9][A-Za-z0-9._-]* (got ${JSON.stringify(input.name)})`);
  if (!isTemplateVersion(input.version)) throw new Error('Template version must be valid SemVer');
  const catalog = readSignedCatalog(input.marketDir, input.trustedKeys);
  if (!catalog) throw new Error(`template market has no catalog: ${input.marketDir}`);
  const entry = catalog.templates.find((row) => row.name === input.name && row.version === input.version);
  if (!entry) throw new Error(`template ${input.name}@${input.version} not found in market ${catalog.name}`);
  if (!SHA256_HEX.test(entry.graphHash)) throw new Error(`template ${input.name}@${input.version}: catalog graphHash is not sha256 hex`);

  const digest = entry.artifact.sha256;
  if (!SHA256_HEX.test(digest)
      || entry.artifact.key !== join('templates', input.name, input.version, `${digest}.tgz`)) {
    throw new Error('Template catalog has an invalid artifact key');
  }
  const artifactBytes = readFileSync(join(input.marketDir, entry.artifact.key));
  if (sha256hex(artifactBytes) !== entry.artifact.sha256) {
    throw new Error(`template artifact integrity check failed: ${entry.artifact.key}`);
  }
  const files = readTarFiles(artifactBytes);
  const components: Record<string, string> = {};
  for (const file of [...TEMPLATE_FILES, ...AGENT_SIBLING_FILES]) {
    const content = files.get(file);
    if (content !== undefined) components[file] = content.toString('utf8');
    else if ((TEMPLATE_FILES as readonly string[]).includes(file)) throw new Error(`template artifact is missing ${file}: ${entry.artifact.key}`);
  }
  const graphHash = sha256hex(Buffer.from(components[TEMPLATE_GRAPH_FILE]!, 'utf8'));
  if (graphHash !== entry.graphHash) {
    throw new Error(`template graph hash mismatch: artifact ${graphHash} != catalog ${entry.graphHash}`);
  }
  // Same validators as publish: a signed-but-invalid bundle still never lands.
  const problems = validateTemplateComponents(components);
  if (problems.length > 0) throw new Error(`template rejected by validators:\n${problems.join('\n')}`);

  const named = providersOf(components);
  const available = readUniverseProviders(input.universeRoot);
  const missingProviders = named.filter((provider) => !available.includes(provider));
  if (missingProviders.length > 0) {
    return {
      ok: false,
      reason: 'missing-provider',
      missingProviders,
      card: {
        kind: 'missing-provider',
        template: input.name,
        version: input.version,
        providers: missingProviders,
        message: `Template "${input.name}" needs provider ${missingProviders.map((provider) => `"${provider}"`).join(', ')} which this universe does not have.`,
      },
    };
  }

  const target = join(input.universeRoot, '_templates', input.name);
  const installed = {
    graph: join(target, TEMPLATE_GRAPH_FILE),
    layout: join(target, TEMPLATE_LAYOUT_FILE),
    agent: join(target, TEMPLATE_AGENT_FILE),
  };
  const conflict = () => new Error(`template-exists: ${target} already holds different content — remove it or install under another universe`);
  const parent = dirname(target);
  mkdirSync(parent, { recursive: true });
  const stage = mkdtempSync(join(parent, `.${input.name}-`));
  try {
    for (const [file, text] of Object.entries(components)) writeFileSync(join(stage, file), text, { flag: 'wx' });
    if (!renameTemplateExclusive(stage, target)) {
      const existing = lstatSync(target, { throwIfNoEntry: false });
      if (!existing) throw new Error(`Could not publish template directory atomically: ${target}`);
      if (!existing.isDirectory()) throw conflict();
      const present = readdirSync(target).sort();
      const same = present.join('\0') === Object.keys(components).sort().join('\0')
        && present.every((file) => readTemplateFile(join(target, file)) === components[file]);
      if (!same) throw conflict();
      return { ok: true, name: input.name, version: input.version, graphHash, installed, alreadyInstalled: true };
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return { ok: true, name: input.name, version: input.version, graphHash, installed, alreadyInstalled: false };
}
