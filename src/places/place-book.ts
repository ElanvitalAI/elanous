// MAP-PLACE-BOOK-BY-DISTRICT — policy-configured Korean shop lookup by district with checksum verification and offline cache.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import type { PlaceBookDistrictEntry, PlaceBookDistrictFile, PlaceBookManifest, PlaceBookShop } from '../../scripts/places/make-place-book.js';

export interface PlaceBookPolicy {
  readonly dataset: {
    readonly id: string;
    readonly name: string;
    readonly date: string;
    readonly districtCount: number;
    readonly baseUrl: string;
    readonly manifestFile: string;
    readonly districtFileExt: string;
  };
  readonly limits: {
    readonly maxManifestBytes: number;
    readonly maxDistrictBytes: number;
    readonly fetchTimeoutMs: number;
    readonly maxResults: number;
  };
}

export type PlaceBookErrorCode =
  | 'invalid-policy'
  | 'invalid-query'
  | 'manifest-unavailable'
  | 'district-not-found'
  | 'fetch-failed'
  | 'size-mismatch'
  | 'checksum-mismatch'
  | 'invalid-district-file';

export class PlaceBookError extends Error {
  readonly code: PlaceBookErrorCode;
  constructor(code: PlaceBookErrorCode, message: string) {
    super(message);
    this.name = 'PlaceBookError';
    this.code = code;
  }
}

export interface PlaceBookLookupOptions {
  readonly name?: string;
  readonly address: string;
  readonly districtCode?: string;
  readonly cacheDir: string;
  readonly baseUrl?: string;
  readonly policyPath?: string;
  readonly refreshManifest?: boolean;
  readonly forceFetch?: boolean;
  readonly fetchImpl?: typeof fetch;
}

export interface PlaceBookLookupResult {
  readonly districtCode: string;
  readonly districtName: string;
  readonly sido: string;
  readonly date: string;
  readonly cacheHit: boolean;
  readonly results: readonly PlaceBookShop[];
}

// Known renamed Korean districts mapped to their canonical 5-digit district codes (시군구코드).
const KNOWN_RENAMED_DISTRICTS: readonly { readonly aliases: readonly string[]; readonly codes: readonly string[] }[] = [
  { aliases: ['인천광역시 남구', '인천 남구'], codes: ['28177'] },
  { aliases: ['경상북도 군위군', '경북 군위군'], codes: ['27720', '47720'] },
  { aliases: ['충청남도 연기군', '충남 연기군'], codes: ['36110'] },
  { aliases: ['강원도 춘천시'], codes: ['51110', '42110'] },
  { aliases: ['전라북도 전주시'], codes: ['52110', '45110'] },
];

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const inFlightManifests = new Map<string, Promise<PlaceBookManifest>>();
const inFlightDistricts = new Map<string, Promise<PlaceBookDistrictFile>>();

function reqString(obj: Record<string, unknown>, key: string, section: string): string {
  const v = obj[key];
  if (typeof v !== 'string' || !v.trim()) throw new PlaceBookError('invalid-policy', `${section}.${key} must be a non-empty string`);
  return v.trim();
}

function reqInt(obj: Record<string, unknown>, key: string, section: string): number {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) throw new PlaceBookError('invalid-policy', `${section}.${key} must be a positive integer`);
  return v;
}

export function loadPlaceBookPolicy(policyPath = join(policiesDir(), 'place-book.yaml')): PlaceBookPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8'));
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.dataset) || !isRecord(raw.limits)) {
    throw new PlaceBookError('invalid-policy', 'place-book policy must have version 1, dataset, and limits');
  }
  return {
    dataset: {
      id: reqString(raw.dataset, 'id', 'dataset'),
      name: reqString(raw.dataset, 'name', 'dataset'),
      date: reqString(raw.dataset, 'date', 'dataset'),
      districtCount: reqInt(raw.dataset, 'district_count', 'dataset'),
      baseUrl: reqString(raw.dataset, 'base_url', 'dataset').replace(/\/+$/, ''),
      manifestFile: reqString(raw.dataset, 'manifest_file', 'dataset'),
      districtFileExt: reqString(raw.dataset, 'district_file_ext', 'dataset'),
    },
    limits: {
      maxManifestBytes: reqInt(raw.limits, 'max_manifest_bytes', 'limits'),
      maxDistrictBytes: reqInt(raw.limits, 'max_district_bytes', 'limits'),
      fetchTimeoutMs: reqInt(raw.limits, 'fetch_timeout_ms', 'limits'),
      maxResults: reqInt(raw.limits, 'max_results', 'limits'),
    },
  };
}

function sha256Hex(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

function writeAtomic(targetPath: string, data: Uint8Array | string): void {
  const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    writeFileSync(tmpPath, data);
    renameSync(tmpPath, targetPath);
  } catch (err) {
    if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });
    throw err;
  }
}

function validateManifest(raw: unknown): PlaceBookManifest | null {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.districts)) return null;
  if (typeof raw.date !== 'string' || typeof raw.datasetId !== 'string') return null;
  for (const d of raw.districts) {
    if (!isRecord(d) || typeof d.code !== 'string' || typeof d.file !== 'string' || typeof d.sha256 !== 'string' || typeof d.size !== 'number') {
      return null;
    }
    if (d.file.includes('/') || d.file.includes('\\') || d.file.includes('..')) return null;
  }
  return raw as unknown as PlaceBookManifest;
}

function parseDistrictBytes(bytes: Uint8Array, entry: PlaceBookDistrictEntry): PlaceBookDistrictFile {
  if (bytes.byteLength !== entry.size) {
    throw new PlaceBookError('size-mismatch', `expected ${entry.size} bytes for ${entry.code}; saw ${bytes.byteLength}`);
  }
  const actualHash = sha256Hex(bytes);
  if (actualHash !== entry.sha256) {
    throw new PlaceBookError('checksum-mismatch', `expected sha256 ${entry.sha256} for ${entry.code}; saw ${actualHash}`);
  }
  try {
    const parsed = JSON.parse(gunzipSync(bytes).toString('utf8')) as unknown;
    if (!isRecord(parsed) || !Array.isArray(parsed.shops)) {
      throw new PlaceBookError('invalid-district-file', `invalid district payload for ${entry.code}`);
    }
    return parsed as unknown as PlaceBookDistrictFile;
  } catch (err) {
    if (err instanceof PlaceBookError) throw err;
    throw new PlaceBookError('invalid-district-file', `could not decompress or parse district ${entry.code}`);
  }
}

async function fetchBytes(url: string, maxBytes: number, timeoutMs: number, fetchImpl: typeof fetch): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new PlaceBookError('fetch-failed', `fetch failed for ${url}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) {
    throw new PlaceBookError('fetch-failed', `expected 200 from ${url}; saw ${res.status}`);
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw new PlaceBookError('size-mismatch', `response from ${url} exceeded limit ${maxBytes} (${buf.byteLength} bytes)`);
  }
  return buf;
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, '');
}

/** Resolve a district entry by explicit code, former code, current name, or renamed district alias. */
export function resolveDistrict(
  manifest: PlaceBookManifest,
  query: { readonly address: string; readonly districtCode?: string },
): PlaceBookDistrictEntry | undefined {
  const code = query.districtCode?.trim();
  if (code) {
    const exact = manifest.districts.find((d) => d.code === code || d.formerCodes?.includes(code));
    if (exact) return exact;
  }
  const addrNorm = normalizeText(query.address);
  if (!addrNorm) return undefined;

  const codeInAddr = /\b(\d{5})\b/.exec(query.address)?.[1];
  if (codeInAddr) {
    const byCode = manifest.districts.find((d) => d.code === codeInAddr || d.formerCodes?.includes(codeInAddr));
    if (byCode) return byCode;
  }

  for (const known of KNOWN_RENAMED_DISTRICTS) {
    if (known.aliases.some((a) => addrNorm.includes(normalizeText(a)))) {
      const hit = manifest.districts.find((d) => known.codes.includes(d.code) || d.formerCodes?.some((fc) => known.codes.includes(fc)));
      if (hit) return hit;
    }
  }

  const candidates: { entry: PlaceBookDistrictEntry; score: number }[] = [];
  for (const entry of manifest.districts) {
    const full = normalizeText(`${entry.sido}${entry.name}`);
    const nameOnly = normalizeText(entry.name);
    if (full && addrNorm.includes(full)) {
      candidates.push({ entry, score: full.length + 100 });
      continue;
    }
    if (entry.aliases) {
      let aliasMatch = 0;
      for (const alias of entry.aliases) {
        const aliasNorm = normalizeText(alias);
        if (aliasNorm && addrNorm.includes(aliasNorm)) aliasMatch = Math.max(aliasMatch, aliasNorm.length + 50);
      }
      if (aliasMatch > 0) {
        candidates.push({ entry, score: aliasMatch });
        continue;
      }
    }
    if (nameOnly && addrNorm.includes(nameOnly)) {
      candidates.push({ entry, score: nameOnly.length });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.entry;
}

function matchShop(shop: PlaceBookShop, nameNorm: string, addrNorm: string): boolean {
  const shopFullName = normalizeText(`${shop.name}${shop.branch}`);
  const shopName = normalizeText(shop.name);
  if (nameNorm && !shopFullName.includes(nameNorm) && !shopName.includes(nameNorm)) return false;

  const roadNorm = normalizeText(shop.roadAddress);
  const bldgNorm = normalizeText(shop.building);
  const dongNorm = normalizeText(shop.neighbourhood);
  const combined = `${roadNorm}${bldgNorm}${dongNorm}`;
  if (!addrNorm) return true;
  if (combined.includes(addrNorm) || roadNorm.includes(addrNorm)) return true;

  const tokens = addrNorm.split(/[^a-z0-9가-힣]+/).filter((t) => t.length >= 2);
  if (tokens.length === 0) return combined.includes(addrNorm);
  return tokens.every((t) => combined.includes(t));
}

/** Look up a shop by name and address, fetching only the required district file and caching it locally. */
export async function lookupPlace(opts: PlaceBookLookupOptions): Promise<PlaceBookLookupResult> {
  const startedAt = Date.now();
  const address = opts.address?.trim() ?? '';
  const name = opts.name?.trim() ?? '';
  if (!address && !opts.districtCode?.trim()) {
    throw new PlaceBookError('invalid-query', 'address or districtCode is required');
  }

  const policy = loadPlaceBookPolicy(opts.policyPath);
  const baseUrl = (opts.baseUrl ?? policy.dataset.baseUrl).replace(/\/+$/, '');
  const fetchImpl = opts.fetchImpl ?? fetch;
  const rootDir = resolve(opts.cacheDir);
  const districtsDir = join(rootDir, 'districts');
  mkdirSync(districtsDir, { recursive: true });

  const manifestPath = join(rootDir, policy.dataset.manifestFile);
  let manifest: PlaceBookManifest | null = null;
  if (existsSync(manifestPath)) {
    try {
      manifest = validateManifest(JSON.parse(readFileSync(manifestPath, 'utf8')));
    } catch {
      manifest = null;
    }
  }

  if (!manifest || opts.refreshManifest) {
    const manifestFlightKey = `${rootDir}\0${baseUrl}\0${policy.dataset.manifestFile}`;
    try {
      let manifestPromise = inFlightManifests.get(manifestFlightKey);
      if (!manifestPromise) {
        manifestPromise = (async (): Promise<PlaceBookManifest> => {
          const manifestUrl = `${baseUrl}/${policy.dataset.manifestFile}`;
          const bytes = await fetchBytes(manifestUrl, policy.limits.maxManifestBytes, policy.limits.fetchTimeoutMs, fetchImpl);
          const parsed = validateManifest(JSON.parse(Buffer.from(bytes).toString('utf8')));
          if (!parsed) throw new PlaceBookError('manifest-unavailable', 'manifest failed validation');
          writeAtomic(manifestPath, bytes);
          return parsed;
        })();
        inFlightManifests.set(manifestFlightKey, manifestPromise);
      }
      try {
        manifest = await manifestPromise;
      } finally {
        if (inFlightManifests.get(manifestFlightKey) === manifestPromise) inFlightManifests.delete(manifestFlightKey);
      }
    } catch (err) {
      if (!manifest) {
        debug.log('places.place-book', 'lookup', { outcome: 'manifest-unavailable', durationMs: Date.now() - startedAt });
        throw err instanceof PlaceBookError ? err : new PlaceBookError('manifest-unavailable', String(err));
      }
    }
  }

  const entry = resolveDistrict(manifest, { address, districtCode: opts.districtCode });
  if (!entry) {
    debug.log('places.place-book', 'lookup', { outcome: 'district-not-found', durationMs: Date.now() - startedAt });
    throw new PlaceBookError('district-not-found', 'could not resolve district from query');
  }

  const districtPath = join(districtsDir, entry.file);
  let districtData: PlaceBookDistrictFile | null = null;
  let cacheHit = false;

  if (!opts.forceFetch && existsSync(districtPath)) {
    try {
      const existingBytes = new Uint8Array(readFileSync(districtPath));
      districtData = parseDistrictBytes(existingBytes, entry);
      cacheHit = true;
    } catch {
      districtData = null;
    }
  }

  if (!districtData) {
    const flightKey = `${districtsDir}\0${baseUrl}\0${entry.file}\0${entry.sha256}`;
    try {
      let loadPromise = inFlightDistricts.get(flightKey);
      if (!loadPromise) {
        loadPromise = (async (): Promise<PlaceBookDistrictFile> => {
          const districtUrl = `${baseUrl}/${entry.file}`;
          const bytes = await fetchBytes(districtUrl, policy.limits.maxDistrictBytes, policy.limits.fetchTimeoutMs, fetchImpl);
          const parsed = parseDistrictBytes(bytes, entry);
          writeAtomic(districtPath, bytes);
          return parsed;
        })();
        inFlightDistricts.set(flightKey, loadPromise);
      }
      try {
        districtData = await loadPromise;
      } finally {
        if (inFlightDistricts.get(flightKey) === loadPromise) inFlightDistricts.delete(flightKey);
      }
    } catch (err) {
      const code = err instanceof PlaceBookError ? err.code : 'fetch-failed';
      debug.log('places.place-book', 'lookup', { districtCode: entry.code, cacheHit: false, outcome: code, durationMs: Date.now() - startedAt });
      throw err instanceof PlaceBookError ? err : new PlaceBookError('fetch-failed', String(err));
    }
  }

  const nameNorm = normalizeText(name);
  const addrNorm = normalizeText(address);
  const districtWords = new Set<string>([entry.name, entry.sido, ...(entry.aliases ?? [])].filter(Boolean));
  for (const known of KNOWN_RENAMED_DISTRICTS) {
    if (known.codes.includes(entry.code) || entry.formerCodes?.some((fc) => known.codes.includes(fc))) {
      for (const alias of known.aliases) {
        for (const part of alias.split(/\s+/)) if (part) districtWords.add(part);
      }
    }
  }
  const rawTokens = address.trim().split(/\s+/).filter((t) => t.length >= 2 && !districtWords.has(t));
  const searchAddrNorm = normalizeText(rawTokens.join(' '));

  const results: PlaceBookShop[] = [];
  for (const place of [...districtData.shops, ...(districtData.buildings ?? [])]) {
    if (matchShop(place, nameNorm, searchAddrNorm || addrNorm)) {
      results.push(place);
      if (results.length >= policy.limits.maxResults) break;
    }
  }

  debug.log('places.place-book', 'lookup', {
    districtCode: entry.code,
    cacheHit,
    outcome: 'ok',
    count: results.length,
    durationMs: Date.now() - startedAt,
  });

  return {
    districtCode: entry.code,
    districtName: entry.name,
    sido: entry.sido,
    date: manifest.date,
    cacheHit,
    results,
  };
}
