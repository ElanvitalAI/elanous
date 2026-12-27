// CHAOS-ARMY-HARNESS (ELAN-AUTONOMY-DRILLS) — the Simian Army catalogue reader. Pure parse ⊕ one loader.
// The catalogue is graphs/policies/chaos-monkeys.yaml: monkeys (door ⊕ inject ⊕ expect ⊕ MTTR budget ⊕ live guard) and the
// incident replay library. Unknown doors and incidents that name a missing monkey are errors (fail-closed for the executor).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';

export const CHAOS_DOORS = ['card-ownerless', 'op-organ', 'trigger-tick-lock', 'trigger-cap-starvation', 'trigger-retry', 'liaison', 'heartbeat', 'guardian-pulse', 'reap', 'immune-memory', 'batch-brain', 'guardian-world', 'spot-oscillation', 'extinction', 'lying-diagnosis', 'none'] as const;
export type ChaosDoor = typeof CHAOS_DOORS[number];
export type ChaosUniverse = 'sim' | 'test' | 'live';
export type HealerClass = 'elan' | 'claude-op' | 'crown';

export interface ChaosMonkey {
  readonly id: string;
  readonly family: string;
  readonly stage: 1 | 2;
  readonly title: string;
  readonly antigen: string;
  readonly door: ChaosDoor;
  readonly inject: Readonly<Record<string, unknown>>;
  readonly expect: { readonly detectBy: readonly string[]; readonly healBy: readonly string[] };
  readonly mttrBudgetMin: number;
  readonly gap: string | null;
  readonly universes: readonly ChaosUniverse[];
  readonly live: { readonly allowed: boolean; readonly reversible: boolean; readonly undo: string | null };
}
export interface ChaosIncident {
  readonly id: string; readonly at: string; readonly source: string; readonly replay: string | null;
  readonly overrides: Readonly<Record<string, unknown>>; readonly healer: string; readonly assert: string; readonly stage: 1 | 2; readonly needs: string | null;
}
export interface LiveWindow { readonly id: string; readonly start: string; readonly end: string; readonly monkeys: readonly string[] }
export interface ChaosPolicy {
  readonly tickMin: number; readonly maxTicks: number; readonly reinject: boolean; readonly ledger: string;
  readonly healerClass: Readonly<Record<HealerClass, readonly string[]>>;
  readonly live: { readonly windows: readonly LiveWindow[]; readonly forbid: readonly string[]; readonly avoidHosts: readonly string[]; readonly autoRollback: boolean };
}
export interface ChaosCatalog { readonly policy: ChaosPolicy; readonly monkeys: readonly ChaosMonkey[]; readonly incidents: readonly ChaosIncident[] }

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const UNIVERSES: readonly ChaosUniverse[] = ['sim', 'test', 'live'];

// Guardian and the drill loader must agree before any injection is allowed.
export function missingChaosPairFields(expectation: unknown): string[] {
  const fields = obj(expectation);
  return ['detect_by', 'heal_by'].filter(field => {
    const names = fields[field];
    return !Array.isArray(names) || !names.length || !names.every(name => str(name) !== null);
  });
}

export function parseChaosCatalog(text: string): { catalog: ChaosCatalog | null; errors: string[] } {
  const errors: string[] = [];
  let y: Record<string, unknown>;
  try { y = obj(parse(text)); } catch (e) { return { catalog: null, errors: [`yaml: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (y.apiVersion !== 'elanous/chaos-monkeys@1') errors.push('apiVersion must be elanous/chaos-monkeys@1');
  const p = obj(y.policy); const live = obj(p.live); const hc = obj(p.healer_class);
  const num = (v: unknown, at: string): number => { if (typeof v !== 'number' || !(v > 0)) { errors.push(`${at} must be a positive number`); return 1; } return v; };
  const policy: ChaosPolicy = {
    tickMin: num(p.tick_min, 'policy.tick_min'), maxTicks: num(p.max_ticks, 'policy.max_ticks'), reinject: p.reinject === true,
    ledger: str(p.ledger) ?? 'chaos/drills.jsonl',
    healerClass: { elan: strs(hc.elan), 'claude-op': strs(hc['claude-op']), crown: strs(hc.crown) },
    live: {
      windows: (Array.isArray(live.windows) ? live.windows : []).map(w => { const o = obj(w); return { id: String(o.id ?? ''), start: String(o.start ?? ''), end: String(o.end ?? ''), monkeys: strs(o.monkeys) }; }),
      forbid: strs(live.forbid), avoidHosts: strs(live.avoid_hosts), autoRollback: live.auto_rollback !== false,
    },
  };
  const seen = new Set<string>();
  const monkeys: ChaosMonkey[] = (Array.isArray(y.monkeys) ? y.monkeys : []).map((raw, i) => {
    const m = obj(raw); const id = str(m.id) ?? `#${i}`; const at = `monkeys[${id}]`;
    if (seen.has(id)) errors.push(`${at}: duplicate id`); seen.add(id);
    const antigen = str(m.antigen);
    if (!antigen) errors.push(`${at}: antigen is required (use an immune.yaml antigens[].id)`);
    const door = String(m.door ?? '') as ChaosDoor;
    if (!(CHAOS_DOORS as readonly string[]).includes(door)) errors.push(`${at}: unknown door ${door} (known: ${CHAOS_DOORS.join(', ')})`);
    const e = obj(m.expect);
    for (const field of missingChaosPairFields(e)) {
      errors.push(`${at}: expect.${field} requires a nonempty list of names`);
    }
    if (door === 'none' && !str(m.gap)) errors.push(`${at}: door none needs a gap line naming the missing organ`);
    const universes = strs(m.universes).filter((u): u is ChaosUniverse => (UNIVERSES as readonly string[]).includes(u));
    const l = obj(m.live);
    return {
      id, family: String(m.family ?? ''), stage: m.stage === 2 ? 2 : 1, title: String(m.title ?? ''), antigen: antigen ?? '', door,
      inject: obj(m.inject), expect: { detectBy: strs(e.detect_by), healBy: strs(e.heal_by) }, mttrBudgetMin: num(m.mttr_budget_min, `${at}.mttr_budget_min`),
      gap: str(m.gap), universes: universes.length ? universes : ['sim'],
      live: { allowed: l.allowed === true, reversible: l.reversible !== false, undo: str(l.undo) },
    };
  });
  const ids = new Set(monkeys.map(m => m.id));
  const incidents: ChaosIncident[] = (Array.isArray(y.incidents) ? y.incidents : []).map((raw, i) => {
    const r = obj(raw); const id = str(r.id) ?? `#${i}`;
    const replay = str(r.replay) === 'none' ? null : str(r.replay);
    if (replay && !ids.has(replay)) errors.push(`incidents[${id}]: replay names unknown monkey ${replay}`);
    if (!replay && !str(r.needs)) errors.push(`incidents[${id}]: replay none needs a «needs» line`);
    return { id, at: String(r.at ?? ''), source: String(r.source ?? ''), replay, overrides: obj(r.overrides), healer: String(r.healer ?? ''),
      assert: String(r.assert ?? ''), stage: r.stage === 2 ? 2 : 1, needs: str(r.needs) };
  });
  return { catalog: errors.length ? null : { policy, monkeys, incidents }, errors };
}

export const chaosCatalogPath = (repo = resolve(import.meta.dir, '../../..')): string => join(repo, 'graphs', 'policies', 'chaos-monkeys.yaml');

export function loadChaosCatalog(path = chaosCatalogPath()): ChaosCatalog {
  const { catalog, errors } = parseChaosCatalog(readFileSync(path, 'utf8'));
  if (!catalog) throw new Error(`chaos catalogue ${path}: ${errors.join('; ')}`);
  const immune = obj(parse(readFileSync(join(dirname(path), 'immune.yaml'), 'utf8')));
  const ids = new Set((Array.isArray(immune.antigens) ? immune.antigens : []).map(row => str(obj(row).id)));
  const unknown = catalog.monkeys.filter(m => !ids.has(m.antigen));
  if (unknown.length) throw new Error(`chaos catalogue ${path}: ${unknown.map(m => `monkeys[${m.id}]: unknown antigen ${m.antigen} (use an immune.yaml antigens[].id)`).join('; ')}`);
  return catalog;
}

export function healerClassOf(policy: ChaosPolicy, healer: string | null): HealerClass | null {
  if (!healer) return null;
  for (const c of ['crown', 'claude-op', 'elan'] as const) if (policy.healerClass[c].includes(healer)) return c;
  return null;
}
