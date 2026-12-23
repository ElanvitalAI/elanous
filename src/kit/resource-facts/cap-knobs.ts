// GUARDIAN-CAPACITY-KNOBS-IN-LEDGER (0.4.14 P0 · 대표 12-13 16:4x «로컬 msb1 을 검사 후보로 — 이렇게 리터럴을 쓰는 구조가 문제 · DB 로
// 컨트롤해야 · 이것 때문에 PR 까지 나가는 게 문제» · «수호자가 DB 를 통해서 이런 리스트 관리 · YAML 로 관리해도 결국 PR 이 생긴다»).
//
// S: 12-13 msb1 (32 cores · 512 GB · 325 GB free) sat outside every land tsc pool on a load-average line (0.85 / 4 free cores) its
//    macOS disk-bound load average tripped, while 16 GB spots held the gate role. Moving msb1 back in needed a code or YAML PR
//    (#46002), and the next host would need another one: the numbers that decide «which host takes which work» were literals.
// C: the host already has one row in the nexus world registry (lease ledger `world-actor` · `eln world host`), GUARDIAN already
//    writes GUARDIAN-only fields there (health · heartbeat · capacity facts) through one audited write door (host-registry.ts).
// Q: how does GUARDIAN change a host's load line / memory reserve / per-purpose admission without a PR, while the rule (which knobs
//    exist, their allowed range) stays reviewed YAML?
// A: knobs are numbers in the host row's `meta.capacity` (beside the measured facts), declared with their range in
//    graphs/policies/host-registry.yaml `capacity_knobs` and refused out of range at write. Readers ask this module: the ledger value
//    for the host, else the owning policy's YAML default. Pure readers take the host fact (`guardian` = the row's GUARDIAN fields).
// 세 얼굴: 관측 = `eln world host show <host>` (knob ⊕ audit row) ⊕ `LAND_CHECK_HOSTS … skipped=<host>:load/cpu_…>_<line>` (the line
//          a reader used) · 판단 근거 = host-registry.yaml capacity_knobs (range) ⊕ the ledger row ⊕ the owning YAML default ·
//          수복과 인계 = an out-of-range write is refused whole (named knob · range); `--cap <knob>=-` returns the host to the YAML default.
import type { HostTagSchema } from './host-tags.js';

export const KNOB = { loadLine: 'load_line', minFreeCores: 'min_free_cores', memReserveGb: 'mem_reserve_gb', eligible: 'eligible', cpuByUse: 'cpu_by_use', reviewCap: 'review_cap', memorySeats: 'memory_seats', slots: 'slots', keepUntil: 'keep_until' } as const;
export const eligibleKnob = (purpose: string): string => `${KNOB.eligible}.${purpose}`;

/** Anything that carries the registry row's GUARDIAN fields (HostFact · CapacityFact · a sim row). */
export interface KnobCarrier { readonly guardian?: Readonly<Record<string, unknown>> | undefined }

/** Pure: the knob value GUARDIAN wrote on this host's row · null = none (the YAML default applies). */
export function knobOf(f: KnobCarrier | null | undefined, key: string): number | null {
  const cap = f?.guardian?.capacity;
  if (!cap || typeof cap !== 'object') return null;
  const v = (cap as Record<string, unknown>)[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Pure: the moment up to which the values on this host were asked to stay · null = none, or it has passed. */
export function keptUntil(f: KnobCarrier | null | undefined, now: Date): Date | null {
  const sec = knobOf(f, KNOB.keepUntil);
  return sec !== null && sec * 1000 > now.getTime() ? new Date(sec * 1000) : null;
}

export interface ResolvedKnob { readonly value: number; readonly source: 'ledger' | 'yaml' }
/** Pure: the ledger value for this host, else the owning policy's default. */
export function resolveKnob(f: KnobCarrier | null | undefined, key: string, yamlDefault: number): ResolvedKnob {
  const v = knobOf(f, key);
  return v === null ? { value: yamlDefault, source: 'yaml' } : { value: v, source: 'ledger' };
}

/** Pure: per-purpose admission override · true = admit without the role/tag · false = never · null = the role/tag decides. */
export function eligibleOverride(f: KnobCarrier | null | undefined, purpose: string): boolean | null {
  const v = knobOf(f, eligibleKnob(purpose));
  return v === null ? null : v >= 1;
}

/** Pure: is `key` a capacity knob under the schema (`load_line` · `eligible.tsc`)? Its range, or null. */
export function knobRule(key: string, schema: Pick<HostTagSchema, 'capacityKnobs'>, purposes: readonly string[]): { min: number; max: number; perPurpose: boolean; integer?: boolean } | null {
  const knobs = schema.capacityKnobs ?? {};
  const dot = key.indexOf('.');
  if (dot < 0) { const r = knobs[key]; return r && !r.perPurpose ? r : null; }
  const r = knobs[key.slice(0, dot)];
  return r && r.perPurpose && purposes.includes(key.slice(dot + 1)) ? r : null;
}

/** Pure: a write of `key` = `value` checked against the schema · knob false = not a knob (the caller checks capacity facts) ·
 *  error null = valid. `value` null = unset (back to the YAML default). Never clamps silently: out of range is refused. */
export function checkKnobWrite(key: string, value: number | null, schema: Pick<HostTagSchema, 'capacityKnobs'>, purposes: readonly string[]): { knob: boolean; error: string | null } {
  const r = knobRule(key, schema, purposes);
  if (!r) return { knob: false, error: null };
  if (value === null) return { knob: true, error: null };
  if (typeof value !== 'number' || !Number.isFinite(value)) return { knob: true, error: `capacity knob ${key} must be a number` };
  if (value < r.min || value > r.max) return { knob: true, error: `capacity knob ${key}=${value} outside [${r.min}, ${r.max}] (host-registry.yaml capacity_knobs) — refused` };
  // a per-purpose admission is a switch: 0 or 1 only (terra #46009 r1 — 0.5 would read as «never»)
  if ((r.integer || r.perPurpose) && !Number.isInteger(value)) return { knob: true, error: `capacity knob ${key}=${value} must be a whole number${r.perPurpose ? ' (0 = never · 1 = admitted)' : ''} — refused` };
  return { knob: true, error: null };
}

/** Live: one resource-facts read → host → its row (for readers that only get host names). Unreadable = no knobs (YAML defaults). */
export function liveKnobLookup(): (host: string) => KnobCarrier | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rf = require('./facts.js') as typeof import('./facts.js');
    const by = new Map(rf.resourceFacts({ fresh: true }).hosts.map(h => [h.host.toLowerCase(), h] as const));
    return (host: string) => by.get(host.slice(host.lastIndexOf('@') + 1).toLowerCase());
  } catch { return () => undefined; }
}
