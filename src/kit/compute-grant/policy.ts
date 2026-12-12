// kit/compute-grant — policy (graphs/policies/compute-grant.yaml) · codes · seat tokens. 🔗 내부 문서 `COMPUTE-GRANT`
import { parseFilesPolicy, type GrantFilesPolicy } from './files.js';
import { loadProviderAdapter, type ProviderAdapterSpec } from './providers.js';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { catalogRouteModelId } from '../resource-facts/llm-catalog.js';
import { parseTrustedProxies, readRelayOverlay, withRelayOverlay } from './relay-peer.js';

export interface GrantJobSpec {
  id: string;
  provider: string;
  description: string;
  image: string | null;
  gpuTypes: string[];
  maxSeconds: number;
  maxUsdPerHour: number;
  /** a provider that charges per task, not per second (Meshy · media): the fixed price of one run — the hold and the settle.
   *  null = time-priced (hold = max_seconds × max_usd_per_hour). */
  usdPerRun: number | null;
  /** the only output fields a seat holder gets back (allow-list · anything else the provider returns is dropped) */
  outputFields: string[];
}
/** Class code v1 (대표 12-08 17:3x) — a grant whose provider mints one official, limited, same-day key per seat. */
export interface LlmKeyProviderSpec {
  id: string;
  /** default `eln secret` id of the management (provisioning) key — never printed, never stored in the ledger */
  managementSecret: string;
  apiBase: string;
  keyNamePrefix: string;
  /** clamp: the most one seat's key may be limited to, in micro-USD */
  maxPerSeatMicros: number;
  maxKeysPerGrant: number;
  /** how long a mint in flight blocks its seat from a new mint (llm-keys.ts · §9b) */
  pendingMintGraceMs: number;
  /** provider workspace (slug or id) keys are made in · null = the management key's default */
  workspace: string | null;
  /** how a seat gets the class LLM (GRANT-CLASS-LLM-ALL-TOOLS): `key` = its own limited key is handed to the device once ·
   *  `relay` = the seat key stays in the relay's memory and the device holds only its seat token, calling the relay's protocol
   *  surfaces (llm-relay.ts) — no provider key on the student PC */
  delivery: 'key' | 'relay';
  /** relay delivery: the protocol surfaces the relay speaks for this provider (`/llm/<id>/…`) */
  surfaces: Record<string, LlmSurfaceSpec>;
  /** what the student's tools are pointed at (Codex desktop · Elanous chat) */
  codex: { providerId: string; profile: string; envKey: string; model: string; wireApi: string };
}
/** One protocol a student's tool speaks, relayed to the provider with the seat's key (llm-relay.ts). */
export interface LlmSurfaceSpec {
  id: string;
  /** https base the allowed paths are joined to (e.g. https://openrouter.ai/api) */
  upstream: string;
  /** allowed paths under the surface (anchored regexes over `v1/…`) — anything else is 404 at the relay */
  paths: string[];
  /** how the upstream is given the key */
  auth: 'bearer' | 'x-api-key';
  /** body `model` allow-list (empty = any the key may use) */
  models: string[];
  /** `GET v1/models` answered in this vendor's list shape, filtered to model ids matching `modelsMatch` (Claude Desktop shows only
   *  ids naming claude/anthropic) · null = passed through */
  modelsShape: 'anthropic' | null;
  modelsMatch: string | null;
}
export interface GrantPolicy {
  relay: { bind: string; port: number; publicBase: string | null; maxBodyBytes: number; redeemPerPeerPerMin: number;
    /** socket addresses (a local TLS proxy) allowed to name the caller via X-Forwarded-For (relay-peer.ts) · [] = none */
    trustedProxies: string[] };
  defaults: { runsPerSeatPerHour: number; concurrentPerSeat: number };
  jobs: Record<string, GrantJobSpec>;
  llmKeys: Record<string, LlmKeyProviderSpec>;
  providerAdapters?: Record<string, ProviderAdapterSpec>;
  /** shown next to dollars: ₩ per $ and the zone a `YYYY-MM-DD` expiry ends in (23:59:59 local) */
  display: { krwPerUsd: number; expiryUtcOffsetMinutes: number };
  /** result files kept on the relay past the provider's signed link (files.ts · GRANT-MESHY-GLB-KEEP) */
  files: GrantFilesPolicy;
  /** DESKTOP-CODE-DEFAULT-RELAY — where a bare code (ELN-XXXX-XXXX, no link) is redeemed · null = ask for the link */
  redeem: { defaultRelay: string | null };
}

// SAMPLE-REHEARSAL-1208 P0: the desktop main bundles this module and runs on Electron's Node, where Bun's `import.meta.dir`
// is undefined — `join(undefined, …)` threw at module load («A JavaScript error occurred in the main process», no window).
const HERE = typeof import.meta.dir === 'string' ? import.meta.dir : dirname(fileURLToPath(import.meta.url));
export const COMPUTE_GRANT_POLICY_PATH = join(HERE, '..', '..', '..', 'graphs', 'policies', 'compute-grant.yaml');

const num = (v: unknown, d: number, min = 0): number => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : d);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** `codex.model_route` (a catalog route name) → its model id · `codex.model` (an id given as is) is kept for fixtures. */
function classModel(id: string, c: Record<string, unknown>): string {
  if (typeof c.model_route === 'string' && c.model_route.trim()) return catalogRouteModelId(c.model_route.trim());
  if (typeof c.model === 'string' && /^[\w./:-]{1,120}$/.test(c.model)) return c.model;
  throw new Error(`compute-grant policy: llm_keys.${id}.codex.model_route must name a route of graphs/policies/llm/catalog.yaml`);
}

export function parseGrantPolicy(raw: unknown): GrantPolicy {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const relay = (r.relay ?? {}) as Record<string, unknown>;
  const defaults = (r.defaults ?? {}) as Record<string, unknown>;
  const jobs: Record<string, GrantJobSpec> = {};
  for (const [id, j] of Object.entries((r.jobs ?? {}) as Record<string, Record<string, unknown>>)) {
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id) || !j || typeof j !== 'object') continue;
    jobs[id] = {
      id,
      provider: str(j.provider) ?? 'runpod',
      description: str(j.description) ?? id,
      image: str(j.image),
      gpuTypes: Array.isArray(j.gpu_types) ? j.gpu_types.filter((g): g is string => typeof g === 'string') : [],
      maxSeconds: Math.min(num(j.max_seconds, 300, 1), 3600),
      maxUsdPerHour: num(j.max_usd_per_hour, 0.5, 0),
      usdPerRun: typeof j.usd_per_run === 'number' && Number.isFinite(j.usd_per_run) && j.usd_per_run > 0 ? j.usd_per_run : null,
      outputFields: Array.isArray(j.output_fields) ? j.output_fields.filter((f): f is string => typeof f === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(f)) : [],
    };
  }
  return {
    relay: {
      bind: str(relay.bind) ?? '127.0.0.1',
      port: num(relay.port, 7461, 1),
      publicBase: str(relay.public_base),
      maxBodyBytes: num(relay.max_body_bytes, 65536, 1024),
      redeemPerPeerPerMin: num(relay.redeem_per_peer_per_min, 10, 1),
      trustedProxies: parseTrustedProxies(relay.trusted_proxies),
    },
    defaults: { runsPerSeatPerHour: num(defaults.runs_per_seat_per_hour, 20, 1), concurrentPerSeat: num(defaults.concurrent_per_seat, 1, 1) },
    jobs,
    llmKeys: parseLlmKeys(r.llm_keys),
    providerAdapters: Object.fromEntries(Object.entries((r.provider_adapters ?? {}) as Record<string, unknown>).map(([id, adapter]) => [id, loadProviderAdapter(adapter)])),
    display: {
      krwPerUsd: num((r.display ?? {}).krw_per_usd, 1400, 1),
      expiryUtcOffsetMinutes: Math.max(-720, Math.min(840, Math.round(num((r.display ?? {}).expiry_utc_offset_minutes, 540, -720)))),
    },
    files: parseFilesPolicy(r.files),
    redeem: { defaultRelay: redeemDefaultRelay(r) },
  };
}

/** DESKTOP-CODE-DEFAULT-RELAY — the relay a bare code goes to when the person typed no link: `redeem.default_relay`, else this
 *  host's `relay.public_base`, else null (the caller keeps «Open the shared link, or add the relay address.»). https only, no
 *  trailing slash. Pure on the raw YAML so the desktop main (which bundles the YAML, no file reads) shares it with the CLI. */
export function redeemDefaultRelay(raw: unknown): string | null {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  for (const v of [(r.redeem ?? {}).default_relay, (r.relay ?? {}).public_base]) {
    const t = str(v);
    if (!t) continue;
    let u: URL;
    try { u = new URL(t); } catch { continue; } // «https://host:invalid» and the like are not an address (Terra r1)
    if (u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash && t.startsWith('https://')) return t.replace(/\/+$/, '');
  }
  return null;
}

/** The management key the class grant needs is not stored here — said in people's words, with the one command that fixes it. */
export function missingManagementKeyMessage(secret: string, provider: string): string {
  const name = provider.startsWith('openrouter') ? 'OpenRouter' : provider;
  return `The ${name} management (provisioning) key is not saved on this machine as «${secret}». Save it once with: eln secret set ${secret}` +
    ` — or, if you saved it under another name, add --secret <that name>.`;
}

function parseLlmKeys(raw: unknown): Record<string, LlmKeyProviderSpec> {
  const out: Record<string, LlmKeyProviderSpec> = {};
  for (const [id, v] of Object.entries((raw && typeof raw === 'object' ? raw : {}) as Record<string, Record<string, any>>)) {
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id) || !v || typeof v !== 'object') continue;
    const apiBase = str(v.api_base);
    if (!apiBase || !/^https:\/\/[^\s]+$/.test(apiBase)) continue; // a key provider is only ever reached over https
    const c = (v.codex ?? {}) as Record<string, unknown>;
    const ident = (x: unknown, d: string) => { const t = str(x); return t && /^[A-Za-z0-9_.:/-]{1,96}$/.test(t) ? t : d; };
    out[id] = {
      id,
      managementSecret: ident(v.management_secret, `${id}-mgmt`),
      apiBase: apiBase.replace(/\/+$/, ''),
      keyNamePrefix: ident(v.key_name_prefix, 'eln'),
      maxPerSeatMicros: Math.round(num(v.max_per_seat_usd, 5, 0) * 1e6),
      maxKeysPerGrant: Math.min(Math.round(num(v.max_keys_per_grant, 300, 1)), 5000),
      // never shorter than a provider call can take (20 s timeout · llm-keys.ts): a slow first mint can't overlap a second (r3)
      pendingMintGraceMs: Math.round(num(v.pending_mint_grace_sec, 60, 30) * 1000),
      workspace: ident(v.workspace, '') || null,
      delivery: v.delivery === 'relay' ? 'relay' : 'key',
      surfaces: parseSurfaces(v.relay_surfaces),
      codex: {
        providerId: ident(c.provider_id, `elanous-${id}`),
        profile: ident(c.profile, 'elanous-class'),
        envKey: /^[A-Z][A-Z0-9_]{1,63}$/.test(String(c.env_key ?? '')) ? String(c.env_key) : 'ELANOUS_OPENROUTER_KEY',
        // the class model is a route of the LLM catalog (graphs/policies/llm/catalog.yaml — the one home of model ids)
        model: classModel(id, c),
        wireApi: c.wire_api === 'chat' ? 'chat' : 'responses',
      },
    };
  }
  return out;
}

function parseSurfaces(raw: unknown): Record<string, LlmSurfaceSpec> {
  const out: Record<string, LlmSurfaceSpec> = {};
  for (const [id, v] of Object.entries((raw && typeof raw === 'object' ? raw : {}) as Record<string, Record<string, unknown>>)) {
    if (!/^[a-z][a-z0-9-]{0,23}$/.test(id) || !v || typeof v !== 'object') continue;
    const upstream = str(v.upstream);
    if (!upstream || !/^https:\/\/[^\s]+$/.test(upstream)) continue; // a provider is only ever reached over https
    const paths = (Array.isArray(v.paths) ? v.paths : []).filter((x): x is string => typeof x === 'string' && x.length < 200).filter((x) => { try { new RegExp(x); return true; } catch { return false; } });
    if (!paths.length) continue;
    out[id] = {
      id, upstream: upstream.replace(/\/+$/, ''), paths,
      auth: v.auth === 'x-api-key' ? 'x-api-key' : 'bearer',
      models: (Array.isArray(v.models) ? v.models : []).filter((m): m is string => typeof m === 'string' && /^[\w./:-]{1,120}$/.test(m)),
      modelsShape: v.models_shape === 'anthropic' ? 'anthropic' : null,
      modelsMatch: str(v.models_match),
    };
  }
  return out;
}

/** `2027-01-04` → the last second of that day in the policy's zone (KST by default) · anything else → ISO as given. */
export function endOfDay(input: string, utcOffsetMinutes: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) { const t = new Date(input); if (Number.isNaN(t.getTime())) throw new Error(`not a date: ${input}`); return t.toISOString(); }
  return new Date(Date.parse(`${input}T23:59:59.000Z`) - utcOffsetMinutes * 60_000).toISOString();
}

/** A time with no zone (`2027-01-04T09:00`) is read in the policy zone (KST) · a bare day = its last second · else ISO. */
export function localTime(input: string, utcOffsetMinutes: number): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) return endOfDay(input, utcOffsetMinutes);
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(input);
  if (m) return new Date(Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4] ?? '00'}.000Z`) - utcOffsetMinutes * 60_000).toISOString();
  return endOfDay(input, utcOffsetMinutes);
}

/** «100000krw» · «₩100,000» · «$30» · «30» → micro-USD (won converted at the policy rate). */
export function parseMoney(v: string, krwPerUsd: number): number {
  const t = String(v).trim().replace(/,/g, '');
  const krw = /^(?:₩\s*([0-9.]+)|([0-9.]+)\s*(?:krw|원|₩))$/i.exec(t);
  if (krw) { const n = Number(krw[1] ?? krw[2]); if (!Number.isFinite(n) || n < 0) throw new Error(`not an amount: ${v}`); return Math.floor((n / krwPerUsd) * 1e6); }
  return parseUsd(t);
}
/** «$71.42 (≈ ₩100,000)» */
export const usdKrw = (micros: number, krwPerUsd: number): string => `${usd(micros)} (≈ ₩${Math.round((micros / 1e6) * krwPerUsd).toLocaleString('en-US')})`;

/** The packaged policy ⊕ this host's relay overlay (`ELANOUS_GRANT_RELAY_LOCAL` · relay-peer.ts · GRANT-RELAY-PROXY-PEER). */
export const loadGrantPolicy = (path = COMPUTE_GRANT_POLICY_PATH): GrantPolicy =>
  parseGrantPolicy(withRelayOverlay(parseYaml(readFileSync(path, 'utf8')), readRelayOverlay()));

/** The most one run of a job can cost (the hold), in micro-USD: a per-task price as is · else max_seconds × max_usd_per_hour. */
export const holdMicros = (job: GrantJobSpec): number =>
  job.usdPerRun != null ? Math.ceil(job.usdPerRun * 1e6) : Math.ceil((job.maxSeconds / 3600) * job.maxUsdPerHour * 1e6);

/** $0.10 for whole cents, $0.0983 otherwise (a remaining balance is never rounded up). */
export const usd = (micros: number): string => `$${(Math.round(micros) % 10_000 === 0 ? (micros / 1e6).toFixed(2) : (Math.floor(micros / 100) / 1e4).toFixed(4))}`;
export const parseUsd = (v: string): number => {
  const n = Number(String(v).replace(/^\$/, ''));
  if (!Number.isFinite(n) || n < 0) throw new Error(`not a dollar amount: ${v}`);
  return Math.round(n * 1e6);
};

// Share code — a seat ticket, not a secret key: ELN-XXXX-XXXX from 31 letters people do not confuse (no 0 O 1 I L).
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_RE = /^ELN-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/;
export function newShareCode(): string {
  const pick = () => Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  return `ELN-${pick()}-${pick()}`;
}
/** Typed or pasted code → canonical form (case, spaces, dashes forgiven) · null = not a code. */
export function normalizeShareCode(input: string): string | null {
  const s = String(input).toUpperCase().replace(/[^0-9A-Z]/g, '');
  const body = s.startsWith('ELN') ? s.slice(3) : s;
  if (body.length !== 8) return null;
  const code = `ELN-${body.slice(0, 4)}-${body.slice(4)}`;
  return CODE_RE.test(code) ? code : null;
}
/** A link (https://<relay>/g/<code> · elanous://grant/<code>) or a bare code → {code, relay?}. */
export function parseShareInput(input: string): { code: string; relay: string | null } | null {
  const t = String(input).trim();
  const web = /^(https?:\/\/[^/\s]+(?:\/[^\s]*?)?)\/g\/([A-Za-z0-9-]+)\/?$/.exec(t);
  if (web) { const code = normalizeShareCode(web[2]!); return code ? { code, relay: web[1]! } : null; }
  const deep = /^elanous:\/\/grant\/([A-Za-z0-9-]+)(?:\?relay=([^\s&]+))?$/.exec(t);
  if (deep) {
    const code = normalizeShareCode(deep[1]!);
    if (!code) return null;
    if (!deep[2]) return { code, relay: null };
    // a malformed %-escape or a relay that is not an http(s) origin = not a valid link (never throws)
    let relay: string;
    try { relay = decodeURIComponent(deep[2]); } catch { return null; }
    return /^https?:\/\/[^/\s]+$/.test(relay) ? { code, relay } : null;
  }
  const code = normalizeShareCode(t);
  return code ? { code, relay: null } : null;
}

/** Seat token — the only thing a seat holder keeps. The relay stores its sha256, never the token. */
export const newSeatToken = (): string => `egs_${randomBytes(32).toString('base64url')}`;
export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
export const newId = (prefix: string): string => `${prefix}_${randomBytes(6).toString('hex')}`;
