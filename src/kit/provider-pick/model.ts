// kit/provider-pick — the shared model: capabilities · providers · sources, read from graphs/policies/provider-pick.yaml (the one home
// of provider ids, key refs and seat jobs). 🔗 내부 문서 `COMPUTE-GRANT` §9j · §9k · Atelier uses the same module (no copy).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export type Source = 'own-key' | 'seat' | 'subscription';
export type Locale = 'en' | 'ko';
export interface ProviderSpec { id: string; sources: Source[]; keyRef: string | null; seatJobs: string[] }
export interface CapabilitySpec { id: string; providers: ProviderSpec[]; choices: string[]; guidance: Record<Locale, string> }
export interface ProviderPickPolicy { order: Source[]; capabilities: Record<string, CapabilitySpec> }

/** What resolve() hands back — a handle to plug into an adapter, never a key or a token. */
export type Handle =
  | { source: 'own-key'; keyRef: string }
  | { source: 'seat'; seatsFile: string; seat: string; relay: string; job: string }
  | { source: 'subscription'; vendor: string };
export type Resolution = { provider: string; source: Source; handle: Handle } | { none: true; guidance: string };

const SOURCES: readonly Source[] = ['own-key', 'seat', 'subscription'];
const isSource = (s: unknown): s is Source => typeof s === 'string' && (SOURCES as readonly string[]).includes(s);
const HERE = typeof import.meta.dir === 'string' ? import.meta.dir : dirname(fileURLToPath(import.meta.url));
export const PROVIDER_PICK_POLICY_PATH = join(HERE, '..', '..', '..', 'graphs', 'policies', 'provider-pick.yaml');

export function parseProviderPickPolicy(raw: unknown): ProviderPickPolicy {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const order = Array.isArray(r.order) ? r.order.filter(isSource) : [];
  const capabilities: Record<string, CapabilitySpec> = {};
  for (const [id, c] of Object.entries((r.capabilities ?? {}) as Record<string, any>)) {
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(id) || !c || typeof c !== 'object') continue;
    const providers: ProviderSpec[] = [];
    for (const [pid, p] of Object.entries((c.providers ?? {}) as Record<string, any>)) {
      if (!/^[a-z][a-z0-9-]{0,47}$/.test(pid) || !p || typeof p !== 'object') continue;
      const sources = (Array.isArray(p.sources) ? p.sources : []).filter(isSource);
      if (!sources.length) continue;
      providers.push({ id: pid, sources, keyRef: typeof p.key_ref === 'string' && /^[A-Za-z0-9_.:-]{1,96}$/.test(p.key_ref) ? p.key_ref : null,
        seatJobs: (Array.isArray(p.seat_jobs) ? p.seat_jobs : []).filter((j: unknown): j is string => typeof j === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(j)) });
    }
    const g = (c.guidance ?? {}) as Record<string, unknown>;
    capabilities[id] = { id, providers, choices: Array.isArray(c.choices) ? c.choices.filter((v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(v)) : providers.map(p => p.id), guidance: { en: typeof g.en === 'string' ? g.en : '', ko: typeof g.ko === 'string' ? g.ko : (typeof g.en === 'string' ? g.en : '') } };
  }
  return { order: order.length ? order : [...SOURCES], capabilities };
}

export function loadProviderPickPolicy(path = PROVIDER_PICK_POLICY_PATH): ProviderPickPolicy {
  return parseProviderPickPolicy(parseYaml(readFileSync(path, 'utf8')));
}
