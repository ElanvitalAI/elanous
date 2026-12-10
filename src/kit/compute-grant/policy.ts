// kit/compute-grant — policy (graphs/policies/compute-grant.yaml) · codes · seat tokens. 🔗 내부 문서 `COMPUTE-GRANT`
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { catalogRouteModelId } from '../resource-facts/llm-catalog.js';

export interface GrantJobSpec {
  id: string;
  provider: string;
  description: string;
  image: string | null;
  gpuTypes: string[];
  maxSeconds: number;
  maxUsdPerHour: number;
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
  /** what the student's tools are pointed at (Codex desktop · Elanous chat) */
  codex: { providerId: string; profile: string; envKey: string; model: string; wireApi: string };
}
export interface GrantPolicy {
  relay: { bind: string; port: number; publicBase: string | null; maxBodyBytes: number; redeemPerPeerPerMin: number };
  defaults: { runsPerSeatPerHour: number; concurrentPerSeat: number };
  jobs: Record<string, GrantJobSpec>;
  llmKeys: Record<string, LlmKeyProviderSpec>;
  /** shown next to dollars: ₩ per $ and the zone a `YYYY-MM-DD` expiry ends in (23:59:59 local) */
  display: { krwPerUsd: number; expiryUtcOffsetMinutes: number };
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
    },
    defaults: { runsPerSeatPerHour: num(defaults.runs_per_seat_per_hour, 20, 1), concurrentPerSeat: num(defaults.concurrent_per_seat, 1, 1) },
    jobs,
    llmKeys: parseLlmKeys(r.llm_keys),
    display: {
      krwPerUsd: num((r.display ?? {}).krw_per_usd, 1400, 1),
      expiryUtcOffsetMinutes: Math.max(-720, Math.min(840, Math.round(num((r.display ?? {}).expiry_utc_offset_minutes, 540, -720)))),
    },
  };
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

export const loadGrantPolicy = (path = COMPUTE_GRANT_POLICY_PATH): GrantPolicy => parseGrantPolicy(parseYaml(readFileSync(path, 'utf8')));

/** The most one run of a job can cost (the hold), in micro-USD. */
export const holdMicros = (job: GrantJobSpec): number => Math.ceil((job.maxSeconds / 3600) * job.maxUsdPerHour * 1e6);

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
