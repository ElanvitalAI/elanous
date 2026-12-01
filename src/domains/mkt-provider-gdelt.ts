import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { compilePluginYaml, readPluginYamlGeneratedManifest } from '../plugins/core/plugin-yaml.js';

export interface GdeltRawRow {
  readonly gdeltEventId: string;
  readonly sqlDate: number;
  readonly sourceUrl: string;
  readonly actor1: string;
  readonly actor2: string;
  readonly eventCode: string;
  readonly goldsteinScale: number;
  readonly avgTone: number;
  readonly themes: readonly string[];
  readonly entities: readonly string[];
  readonly headline: string;
}

export interface GdeltEventV1 {
  readonly schema: 'event@1';
  readonly eventId: string;
  readonly provider: 'gdelt';
  readonly sourceId: string;
  readonly sourceUrl: string;
  readonly sqlDate: number;
  readonly actor1: string;
  readonly actor2: string;
  readonly eventCode: string;
  readonly goldsteinScale: number;
  readonly avgTone: number;
  readonly themes: readonly string[];
  readonly entities: readonly string[];
  readonly headline: string;
}

export interface GdeltFixtureReplayResult {
  readonly sceneId: string;
  readonly provider: 'gdelt';
  readonly requiredSecrets: readonly string[];
  readonly allowedEgressDomains: readonly string[];
  readonly events: readonly GdeltEventV1[];
  readonly canonicalHash: string;
}

export interface GdeltBundleAuditResult {
  readonly ok: boolean;
  readonly pluginId: string;
  readonly codeFiles: readonly string[];
  readonly requiredSecrets: readonly string[];
  readonly allowedEgressDomains: readonly string[];
  readonly graphErrors: readonly string[];
  readonly manifestErrors: readonly string[];
}

export class GdeltEgressDeniedError extends Error {
  readonly url: string;
  readonly hostname: string;

  constructor(url: string, hostname: string, message: string) {
    super(message);
    this.name = 'GdeltEgressDeniedError';
    this.url = url;
    this.hostname = hostname;
  }
}

const CODE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mts', '.cts',
  '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.sh', '.bash', '.zsh', '.rb', '.go', '.rs',
]);

const GDELT_ROOT_DOMAIN = 'gdeltproject.org';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`gdelt provider field ${field} must be a non-empty string`);
  }
  return value.trim();
}

function asFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`gdelt provider field ${field} must be a finite number`);
  }
  return value;
}

function asStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`gdelt provider field ${field} must be a string array`);
  }
  return value.map((item) => (item as string).trim());
}

function normalizeHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.+$/, '');
}

function isDomainInside(host: string, allowed: string): boolean {
  const normalizedHost = normalizeHost(host);
  const normalizedAllowed = normalizeHost(allowed);
  if (!normalizedHost || !normalizedAllowed) return false;
  return normalizedHost === normalizedAllowed || normalizedHost.endsWith(`.${normalizedAllowed}`);
}

/** Fail-closed egress check: only HTTPS URLs within the declared gdeltproject.org allowlist are permitted. */
export function assertGdeltEgressAllowed(
  rawUrl: string,
  allowedDomains: readonly string[] = [GDELT_ROOT_DOMAIN],
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new GdeltEgressDeniedError(rawUrl, '', `invalid URL refused by GDELT egress guard: ${rawUrl}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new GdeltEgressDeniedError(
      rawUrl,
      parsed.hostname,
      `non-HTTPS protocol refused by GDELT egress guard: ${parsed.protocol}`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new GdeltEgressDeniedError(
      rawUrl,
      parsed.hostname,
      'credentials in URL are refused by GDELT egress guard',
    );
  }
  const host = normalizeHost(parsed.hostname);
  const insideGdeltRoot = isDomainInside(host, GDELT_ROOT_DOMAIN);
  const matchesAllowed = allowedDomains.some((domain) => isDomainInside(host, domain));
  if (!insideGdeltRoot || !matchesAllowed) {
    throw new GdeltEgressDeniedError(
      rawUrl,
      host,
      `egress host "${host}" is outside GDELT allowlist (${allowedDomains.join(', ')})`,
    );
  }
  return parsed;
}

/** Convert a validated GDELT row into a canonical event@1 record with deterministic sourceId. */
export function normalizeGdeltRowToEventV1(
  row: GdeltRawRow,
  allowedDomains: readonly string[] = [GDELT_ROOT_DOMAIN],
): GdeltEventV1 {
  const validatedUrl = assertGdeltEgressAllowed(row.sourceUrl, allowedDomains);
  const sourceId = `gdelt:${row.sqlDate}:${row.gdeltEventId}`;
  return {
    schema: 'event@1',
    eventId: `ev:${sourceId}`,
    provider: 'gdelt',
    sourceId,
    sourceUrl: validatedUrl.toString(),
    sqlDate: row.sqlDate,
    actor1: row.actor1,
    actor2: row.actor2,
    eventCode: row.eventCode,
    goldsteinScale: row.goldsteinScale,
    avgTone: row.avgTone,
    themes: [...row.themes],
    entities: [...row.entities],
    headline: row.headline,
  };
}

/** Audit plugins/mkt-provider-gdelt: 0 code files, 0 secrets, parity with plugin.json, graph/v2 valid, gdeltproject.org egress only. */
export function auditGdeltProviderBundle(pluginDir: string): GdeltBundleAuditResult {
  const root = resolve(pluginDir);
  const codeFiles: string[] = [];
  const manifestErrors: string[] = [];
  const graphErrors: string[] = [];
  let pluginId = '';
  let requiredSecrets: string[] = [];
  let allowedEgressDomains: string[] = [];

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (CODE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        codeFiles.push(relative(root, fullPath).replace(/\\/g, '/'));
      }
    }
  };
  if (existsSync(root)) walk(root);
  codeFiles.sort();

  try {
    const generated = compilePluginYaml(root);
    const parsedManifest = JSON.parse(generated) as Record<string, unknown>;
    pluginId = typeof parsedManifest.id === 'string' ? parsedManifest.id : '';
    readPluginYamlGeneratedManifest(root);

    const ext = isRecord(parsedManifest.extensions) && isRecord(parsedManifest.extensions['ai.elanous'])
      ? parsedManifest.extensions['ai.elanous']
      : undefined;
    const customExt = isRecord(ext?.ext) ? ext.ext : undefined;

    if (Array.isArray(customExt?.requiredSecrets)) {
      requiredSecrets = customExt.requiredSecrets.filter((item): item is string => typeof item === 'string');
    }
    if (requiredSecrets.length > 0) {
      manifestErrors.push(`GDELT provider must declare 0 required secrets, found: ${requiredSecrets.join(', ')}`);
    }

    if (Array.isArray(customExt?.allowedEgressDomains)) {
      allowedEgressDomains = customExt.allowedEgressDomains.filter((item): item is string => typeof item === 'string');
    }
    if (allowedEgressDomains.length === 0) {
      manifestErrors.push('GDELT provider must declare allowedEgressDomains');
    }
    for (const domain of allowedEgressDomains) {
      if (!isDomainInside(domain, GDELT_ROOT_DOMAIN)) {
        manifestErrors.push(`non-gdelt egress domain forbidden in manifest: ${domain}`);
      }
    }

    const declaredCaps = Array.isArray(ext?.capabilities)
      ? ext.capabilities.filter((item): item is string => typeof item === 'string')
      : [];
    for (const cap of declaredCaps) {
      if (cap.startsWith('net:')) {
        const host = cap.slice('net:'.length);
        if (!isDomainInside(host, GDELT_ROOT_DOMAIN)) {
          manifestErrors.push(`network capability outside gdeltproject.org forbidden: ${cap}`);
        }
      }
    }

    const graphAssets = Array.isArray(ext?.graphs)
      ? ext.graphs.filter((item): item is string => typeof item === 'string')
      : [];
    for (const asset of graphAssets) {
      const fullGraphPath = resolve(root, asset);
      const lowered = lowerGraphV2(readFileSync(fullGraphPath, 'utf8'), { label: asset });
      for (const err of lowered.errors) {
        graphErrors.push(`${err.path}: ${err.message}`);
      }
      if (!lowered.template) {
        graphErrors.push(`${asset}: graph failed to lower`);
      }
    }
  } catch (error) {
    manifestErrors.push(error instanceof Error ? error.message : String(error));
  }

  return {
    ok: codeFiles.length === 0 && graphErrors.length === 0 && manifestErrors.length === 0,
    pluginId,
    codeFiles,
    requiredSecrets,
    allowedEgressDomains,
    graphErrors,
    manifestErrors,
  };
}

/** Load a declarative 2022 GDELT scene fixture YAML and emit canonical event@1 rows with sourceId. */
export function loadGdeltFixtureEvents(fixturePath: string): GdeltFixtureReplayResult {
  const parsed = parseYaml(readFileSync(fixturePath, 'utf8'));
  if (!isRecord(parsed)) throw new Error('GDELT fixture YAML must be a mapping');

  const sceneId = asNonEmptyString(parsed.scene_id, 'scene_id');
  const provider = asNonEmptyString(parsed.provider, 'provider');
  if (provider !== 'gdelt') throw new Error(`unexpected provider in fixture: ${provider}`);

  const requiredSecrets = Array.isArray(parsed.required_secrets)
    ? asStringArray(parsed.required_secrets, 'required_secrets')
    : [];
  if (requiredSecrets.length > 0) {
    throw new Error('GDELT fixture must require 0 secrets');
  }

  const allowedEgressDomains = asStringArray(parsed.allowed_egress_domains, 'allowed_egress_domains');
  for (const domain of allowedEgressDomains) {
    if (!isDomainInside(domain, GDELT_ROOT_DOMAIN)) {
      throw new GdeltEgressDeniedError(
        `https://${domain}/`,
        domain,
        `fixture allowlist domain "${domain}" is outside ${GDELT_ROOT_DOMAIN}`,
      );
    }
  }

  const rowsRaw = parsed.rows;
  if (!Array.isArray(rowsRaw) || rowsRaw.length === 0) {
    throw new Error('GDELT fixture requires a non-empty rows list');
  }

  const events: GdeltEventV1[] = rowsRaw.map((entry, idx) => {
    if (!isRecord(entry)) throw new Error(`rows[${idx}] must be a mapping`);
    return normalizeGdeltRowToEventV1(
      {
        gdeltEventId: asNonEmptyString(entry.gdelt_event_id, `rows[${idx}].gdelt_event_id`),
        sqlDate: asFiniteNumber(entry.sql_date, `rows[${idx}].sql_date`),
        sourceUrl: asNonEmptyString(entry.source_url, `rows[${idx}].source_url`),
        actor1: asNonEmptyString(entry.actor1, `rows[${idx}].actor1`),
        actor2: asNonEmptyString(entry.actor2, `rows[${idx}].actor2`),
        eventCode: asNonEmptyString(entry.event_code, `rows[${idx}].event_code`),
        goldsteinScale: asFiniteNumber(entry.goldstein_scale, `rows[${idx}].goldstein_scale`),
        avgTone: asFiniteNumber(entry.avg_tone, `rows[${idx}].avg_tone`),
        themes: asStringArray(entry.themes, `rows[${idx}].themes`),
        entities: asStringArray(entry.entities, `rows[${idx}].entities`),
        headline: asNonEmptyString(entry.headline, `rows[${idx}].headline`),
      },
      allowedEgressDomains,
    );
  });

  const payload = {
    sceneId,
    provider: 'gdelt' as const,
    requiredSecrets,
    allowedEgressDomains,
    events,
  };
  const canonicalHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  return {
    ...payload,
    canonicalHash,
  };
}

/** Egress-guarded live/mock GDELT fetch: refuses out-of-bundle domains BEFORE invoking fetcher. */
export async function fetchGdeltEvents(
  endpointUrl: string,
  opts: {
    readonly allowedDomains?: readonly string[];
    readonly fetcher: (url: string) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
  },
): Promise<readonly GdeltEventV1[]> {
  const allowedDomains = opts.allowedDomains ?? [GDELT_ROOT_DOMAIN];
  const validated = assertGdeltEgressAllowed(endpointUrl, allowedDomains);
  const res = await opts.fetcher(validated.toString());
  if (!res.ok) {
    throw new Error(`GDELT fetch failed with status ${res.status}`);
  }
  const body = await res.json();
  if (!isRecord(body) || !Array.isArray(body.rows)) {
    throw new Error('GDELT response must be an object containing a rows array');
  }
  return body.rows.map((entry, idx) => {
    if (!isRecord(entry)) throw new Error(`response.rows[${idx}] must be an object`);
    return normalizeGdeltRowToEventV1(
      {
        gdeltEventId: asNonEmptyString(entry.gdeltEventId, `response.rows[${idx}].gdeltEventId`),
        sqlDate: asFiniteNumber(entry.sqlDate, `response.rows[${idx}].sqlDate`),
        sourceUrl: asNonEmptyString(entry.sourceUrl, `response.rows[${idx}].sourceUrl`),
        actor1: asNonEmptyString(entry.actor1, `response.rows[${idx}].actor1`),
        actor2: asNonEmptyString(entry.actor2, `response.rows[${idx}].actor2`),
        eventCode: asNonEmptyString(entry.eventCode, `response.rows[${idx}].eventCode`),
        goldsteinScale: asFiniteNumber(entry.goldsteinScale, `response.rows[${idx}].goldsteinScale`),
        avgTone: asFiniteNumber(entry.avgTone, `response.rows[${idx}].avgTone`),
        themes: asStringArray(entry.themes, `response.rows[${idx}].themes`),
        entities: asStringArray(entry.entities, `response.rows[${idx}].entities`),
        headline: asNonEmptyString(entry.headline, `response.rows[${idx}].headline`),
      },
      allowedDomains,
    );
  });
}
