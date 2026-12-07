import type { ElanContractSpec } from './contract.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** agent.yaml `elan:` (resident Elan organs) — every number a `$policies` ref of the declaring agent. */
export interface ElanResidentSpec {
  readonly brain: {
    readonly model: string; readonly perHourMax: number; readonly timeoutSec: number; readonly picksMax: number;
    /** ELAN-INTELLIGENCE-CONTRACT: a turn without a breach every N min (0 / absent = breach only). */
    readonly periodicEveryMin?: number;
    /** pick outcomes kept and shown to the next turn (0 / absent = no outcome loop). */
    readonly outcomesKept?: number;
    /** the same pick with no effect this many times leaves the table (0 / absent = never). */
    readonly noEffectExcludeAfter?: number;
  } | null;
  readonly selfCheck: { readonly afterMin: number };
  /** ELAN-INTELLIGENCE-CONTRACT (./contract.ts) · absent = no contract (a plain resident Elan). */
  readonly contract?: ElanContractSpec | null;
}

export function parseElanResident(raw: unknown, num: (v: unknown, at: string) => number | null, at = 'elan'): { spec: ElanResidentSpec | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { spec: null, errors: [`${at} must be a mapping { self_check · brain · contract }`] };
  for (const k of Object.keys(raw)) if (k !== 'self_check' && k !== 'brain' && k !== 'contract') errors.push(`${at}.${k}: unknown key (self_check | brain | contract)`);
  const n = (v: unknown, a: string): number => { const x = num(v, a); if (x === null || !Number.isFinite(x) || x < 0) { errors.push(`${a} must be $policies.<name> (≥ 0)`); return NaN; } return x; };
  const sc = isObj(raw.self_check) ? raw.self_check : null;
  if (!sc) errors.push(`${at}.self_check is required (an Elan checks its own verdict)`);
  const selfCheck = { afterMin: sc ? n(sc.after_min, `${at}.self_check.after_min`) : NaN };
  const b = raw.brain === undefined ? null : isObj(raw.brain) ? raw.brain : (errors.push(`${at}.brain must be a mapping { model · per_hour_max · timeout_sec · picks_max }`), null);
  const BRAIN_KEYS = ['model', 'per_hour_max', 'timeout_sec', 'picks_max', 'periodic_every_min', 'outcomes_kept', 'no_effect_exclude_after'];
  if (b) for (const k of Object.keys(b)) if (!BRAIN_KEYS.includes(k)) errors.push(`${at}.brain.${k}: unknown key (${BRAIN_KEYS.join(' | ')})`);
  const brain = b ? {
    model: s(b.model), perHourMax: n(b.per_hour_max, `${at}.brain.per_hour_max`), timeoutSec: n(b.timeout_sec, `${at}.brain.timeout_sec`), picksMax: n(b.picks_max, `${at}.brain.picks_max`),
    ...(b.periodic_every_min !== undefined ? { periodicEveryMin: n(b.periodic_every_min, `${at}.brain.periodic_every_min`) } : {}),
    ...(b.outcomes_kept !== undefined ? { outcomesKept: n(b.outcomes_kept, `${at}.brain.outcomes_kept`) } : {}),
    ...(b.no_effect_exclude_after !== undefined ? { noEffectExcludeAfter: n(b.no_effect_exclude_after, `${at}.brain.no_effect_exclude_after`) } : {}),
  } : null;
  if (brain && !brain.model) errors.push(`${at}.brain.model names a uses.yaml loop-voice grade, a route id or an ACP ref (agy:… · claude:…)`);
  let contract: ElanContractSpec | null = null;
  if (raw.contract !== undefined) {
    const c = isObj(raw.contract) ? raw.contract : null;
    if (!c) errors.push(`${at}.contract must be a mapping { organs · silence_bus_every_min · activation }`);
    else {
      for (const k of Object.keys(c)) if (!['organs', 'graph_organs', 'silence_bus_every_min', 'activation'].includes(k)) errors.push(`${at}.contract.${k}: unknown key (organs | graph_organs | silence_bus_every_min | activation)`);
      const graphOrgans: Record<string, { graph: string; file: string }> = {};
      if (c.graph_organs !== undefined) {
        if (!isObj(c.graph_organs)) errors.push(`${at}.contract.graph_organs must map organ → { graph · file }`);
        else for (const [organ, g] of Object.entries(c.graph_organs)) {
          if (!isObj(g) || !s(g.graph) || !s(g.file) || s(g.file).includes('..')) errors.push(`${at}.contract.graph_organs.${organ} needs { graph: <trigger id>, file: <path under the agent home> }`);
          else graphOrgans[organ] = { graph: s(g.graph), file: s(g.file) };
        }
      }
      const organs: Record<string, string[]> = {};
      if (!isObj(c.organs)) errors.push(`${at}.contract.organs must map each KPI to its organs (action ids) — [] = none built yet (each breach names the gap)`);
      else for (const [kpi, list] of Object.entries(c.organs)) {
        if (!Array.isArray(list) || list.some(x => !s(x))) errors.push(`${at}.contract.organs.${kpi} must be a list of action ids`);
        else organs[kpi] = list.map(x => s(x));
      }
      const a = isObj(c.activation) ? c.activation : null;
      if (!a) errors.push(`${at}.contract.activation is required { grace_min · repair_to } (each tick proves the running build)`);
      const repairTo = a ? s(a.repair_to).toUpperCase() : '';
      if (a && !repairTo) errors.push(`${at}.contract.activation.repair_to names the address of the repair card`);
      contract = { organs, ...(Object.keys(graphOrgans).length ? { graphOrgans } : {}), silenceBusEveryMin: n(c.silence_bus_every_min, `${at}.contract.silence_bus_every_min`), activationGraceMin: a ? n(a.grace_min, `${at}.contract.activation.grace_min`) : NaN, repairTo };
    }
  }
  return { spec: errors.length ? null : { brain, selfCheck, ...(contract ? { contract } : {}) }, errors };
}
