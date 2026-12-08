// kit/compute-grant — policy (graphs/policies/compute-grant.yaml) · codes · seat tokens. 🔗 내부 문서 `COMPUTE-GRANT`
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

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
export interface GrantPolicy {
  relay: { bind: string; port: number; publicBase: string | null; maxBodyBytes: number; redeemPerPeerPerMin: number };
  defaults: { runsPerSeatPerHour: number; concurrentPerSeat: number };
  jobs: Record<string, GrantJobSpec>;
}

// SAMPLE-REHEARSAL-1208 P0: the desktop main bundles this module and runs on Electron's Node, where Bun's `import.meta.dir`
// is undefined — `join(undefined, …)` threw at module load («A JavaScript error occurred in the main process», no window).
const HERE = typeof import.meta.dir === 'string' ? import.meta.dir : dirname(fileURLToPath(import.meta.url));
export const COMPUTE_GRANT_POLICY_PATH = join(HERE, '..', '..', '..', 'graphs', 'policies', 'compute-grant.yaml');

const num = (v: unknown, d: number, min = 0): number => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : d);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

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
  };
}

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
