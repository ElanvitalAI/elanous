import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parse as parseYaml } from 'yaml';

import { GRAPH_LAYOUT_API_VERSION, parseGraphLayoutYaml } from '../graph-v2/layout-file.js';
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

const GRAPH_V2_API_VERSION = 'elanous.dev/graph/v2';
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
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

/** Read the three contract components of a template dir, validating each with the real parsers. */
function readTemplateComponents(templateDir: string): { graph: string; layout: string; agent: string; providers: string[] } {
  const components: Record<string, string> = {};
  for (const file of TEMPLATE_FILES) {
    const path = join(templateDir, file);
    if (!existsSync(path)) throw new Error(`template bundle is missing ${file}: ${templateDir}`);
    components[file] = readFileSync(path, 'utf8');
  }
  const graphDoc: unknown = parseYaml(components[TEMPLATE_GRAPH_FILE]);
  if (!isObject(graphDoc) || graphDoc.apiVersion !== GRAPH_V2_API_VERSION) {
    throw new Error(`template ${TEMPLATE_GRAPH_FILE}: apiVersion must be ${GRAPH_V2_API_VERSION}`);
  }
  parseGraphLayoutYaml(components[TEMPLATE_LAYOUT_FILE]);
  const agentDoc: unknown = parseYaml(components[TEMPLATE_AGENT_FILE]);
  if (!isObject(agentDoc)) throw new Error(`template ${TEMPLATE_AGENT_FILE}: expected a YAML object`);
  const providers = new Set<string>();
  collectProviderRefs(graphDoc, providers);
  collectProviderRefs(agentDoc, providers);
  return { graph: components[TEMPLATE_GRAPH_FILE], layout: components[TEMPLATE_LAYOUT_FILE], agent: components[TEMPLATE_AGENT_FILE], providers: [...providers].sort() };
}

/** Minimal ustar reader for the deterministic tarballs packDirDeterministic writes (integrity is the outer sha256 gate). */
function readTarFiles(gzip: Uint8Array): Map<string, Buffer> {
  const tar = gunzipSync(gzip);
  const files = new Map<string, Buffer>();
  let offset = 0;
  const string = (start: number, end: number): string => tar.subarray(offset + start, offset + end).toString('utf8').replace(/\0[\s\S]*$/, '');
  for (; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = string(0, 100);
    const prefix = string(345, 500);
    const size = parseInt(string(124, 136).replace(/[\s]+$/, ''), 8) || 0;
    const flag = header[156] ?? 0x30;
    offset += 512;
    if (flag === 0x30) {
      if (size < 0 || offset + size > tar.length) throw new Error('template artifact: truncated tar entry');
      files.set(prefix ? `${prefix}/${name}` : name, Buffer.from(tar.subarray(offset, offset + size)));
    }
    offset += Math.ceil(size / 512) * 512;
  }
  return files;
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
  if (!version.trim()) throw new Error('template version: expected a non-empty string');
  const components = readTemplateComponents(input.templateDir);
  const artifactBytes = packDirDeterministic(input.templateDir);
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

export function installTemplateBundle(input: {
  readonly marketDir: string;
  readonly name: string;
  readonly version: string;
  readonly universeRoot: string;
  readonly trustedKeys: ReadonlyArray<{ keyId: string; publicKey: string }>;
}): TemplateInstallResult {
  const catalog = readSignedCatalog(input.marketDir, input.trustedKeys);
  if (!catalog) throw new Error(`template market has no catalog: ${input.marketDir}`);
  const entry = catalog.templates.find((row) => row.name === input.name && row.version === input.version);
  if (!entry) throw new Error(`template ${input.name}@${input.version} not found in market ${catalog.name}`);
  if (!SHA256_HEX.test(entry.graphHash)) throw new Error(`template ${input.name}@${input.version}: catalog graphHash is not sha256 hex`);

  const artifactBytes = readFileSync(join(input.marketDir, entry.artifact.key));
  if (sha256hex(artifactBytes) !== entry.artifact.sha256) {
    throw new Error(`template artifact integrity check failed: ${entry.artifact.key}`);
  }
  const files = readTarFiles(artifactBytes);
  const components: Record<string, string> = {};
  for (const file of TEMPLATE_FILES) {
    const content = files.get(file);
    if (content === undefined) throw new Error(`template artifact is missing ${file}: ${entry.artifact.key}`);
    components[file] = content.toString('utf8');
  }
  const graphHash = sha256hex(Buffer.from(components[TEMPLATE_GRAPH_FILE], 'utf8'));
  if (graphHash !== entry.graphHash) {
    throw new Error(`template graph hash mismatch: artifact ${graphHash} != catalog ${entry.graphHash}`);
  }
  const graphDoc: unknown = parseYaml(components[TEMPLATE_GRAPH_FILE]);
  if (!isObject(graphDoc) || graphDoc.apiVersion !== GRAPH_V2_API_VERSION) {
    throw new Error(`template ${TEMPLATE_GRAPH_FILE}: apiVersion must be ${GRAPH_V2_API_VERSION}`);
  }
  const layout = parseGraphLayoutYaml(components[TEMPLATE_LAYOUT_FILE]);
  if (layout.apiVersion !== GRAPH_LAYOUT_API_VERSION) throw new Error('template layout: unexpected apiVersion');
  const agentDoc: unknown = parseYaml(components[TEMPLATE_AGENT_FILE]);
  if (!isObject(agentDoc)) throw new Error(`template ${TEMPLATE_AGENT_FILE}: expected a YAML object`);

  const named = new Set<string>();
  collectProviderRefs(graphDoc, named);
  collectProviderRefs(agentDoc, named);
  const available = readUniverseProviders(input.universeRoot);
  const missingProviders = [...named].filter((provider) => !available.includes(provider));
  if (missingProviders.length > 0) {
    const providers = [...missingProviders].sort();
    return {
      ok: false,
      reason: 'missing-provider',
      missingProviders: providers,
      card: {
        kind: 'missing-provider',
        template: input.name,
        version: input.version,
        providers,
        message: `Template "${input.name}" needs provider ${providers.map((provider) => `"${provider}"`).join(', ')} which this universe does not have.`,
      },
    };
  }

  const target = join(input.universeRoot, '_templates', input.name);
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, TEMPLATE_GRAPH_FILE), components[TEMPLATE_GRAPH_FILE]);
  writeFileSync(join(target, TEMPLATE_LAYOUT_FILE), components[TEMPLATE_LAYOUT_FILE]);
  writeFileSync(join(target, TEMPLATE_AGENT_FILE), components[TEMPLATE_AGENT_FILE]);
  return {
    ok: true,
    name: input.name,
    version: input.version,
    graphHash,
    installed: {
      graph: join(target, TEMPLATE_GRAPH_FILE),
      layout: join(target, TEMPLATE_LAYOUT_FILE),
      agent: join(target, TEMPLATE_AGENT_FILE),
    },
  };
}
