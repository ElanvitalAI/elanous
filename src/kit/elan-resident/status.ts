// kit/elan-resident/status — ELAN-STATUS (대표 12-03 «엘란은 잘 돌고 있나요? … 엘란이 매우 지능적이 되어야 엘라누스가 빛난다»).
// S: an Elan's intelligence lives in five files per agent (elan-brain.jsonl · elan-contract.json · elan-outcomes.jsonl ·
//    last-tick.json / last-pulse.json · agent.yaml elan.brain) — the 12-03 audit read them by hand to learn that all three
//    resident brains sat on the 4th route, guardian picks expired unrun and run-doctor's restarts were all swapped away.
// C: no one line says «which brain · when it last ticked · KPI vs target · what it did or what organ it lacked · defects».
// Q: the smallest read-only view that answers that per resident Elan?
// A: one pure row builder over those files (missing file = «—», never invented) · `eln elan status` prints one line per Elan.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const readJson = (p: string): unknown => { try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null; } catch { return null; } };
/** The last `n` parseable JSON rows of a JSONL file, oldest first ([] = none). */
function tailRows(p: string, n: number): Obj[] {
  try {
    if (!existsSync(p)) return [];
    const lines = readFileSync(p, 'utf8').trimEnd().split('\n').slice(-n);
    return lines.flatMap(l => { try { const j = JSON.parse(l); return isObj(j) ? [j] : []; } catch { return []; } });
  } catch { return []; }
}
const lastRow = (p: string): Obj | null => tailRows(p, 20).at(-1) ?? null;

export interface ElanStatusRow {
  readonly agent: string;
  /** agent.yaml elan.brain.model (a grade · route · ACP ref) — null = no brain declared. */
  readonly brainDeclared: string | null;
  /** the model that answered the last brain turn (null = blocked · none yet). */
  readonly brainModel: string | null;
  readonly brainRuntime: string | null;
  readonly brainAt: string | null;
  /** the last turn's route trail / blocked reason (why it was not the grade's first step). */
  readonly brainWhy: string | null;
  /** the last tick (last-tick.json · guardian last-pulse.json). */
  readonly tickAt: string | null;
  /** «KPI value vs target» line. */
  readonly kpi: string | null;
  /** the newest act or missing organ the contract recorded · else the last pick outcome. */
  readonly last: string | null;
  /** contract defects (silence + blind) · missing organs · unobservable · build. */
  readonly contract: string | null;
}

const ago = (iso: string | null, nowMs: number): string => {
  if (!iso) return '—';
  const m = Math.round((nowMs - Date.parse(iso)) / 60_000);
  return Number.isFinite(m) ? (m < 120 ? `${m}m` : `${Math.round(m / 60)}h`) : '—';
};

/** Pure-ish: one row from an agent's state dir and its agent.yaml elan block (already parsed · null = none). */
export function elanStatusRow(agent: string, dir: string, elanBlock: unknown): ElanStatusRow {
  const brainSpec = isObj(elanBlock) && isObj(elanBlock.brain) && typeof elanBlock.brain.model === 'string' ? elanBlock.brain.model : null;
  const b = lastRow(join(dir, 'elan-brain.jsonl'));
  const trail = b && Array.isArray(b.trail) ? (b.trail as unknown[]).map(String) : [];
  const brainWhy = b ? (typeof b.blocked === 'string' ? `blocked: ${b.blocked}` : trail.length ? trail.join(' · ') : null) : null;
  // tick ⊕ KPI: a v3 supervisor writes last-tick.json (kpiLine) · the guardian writes last-pulse.json (sub KPIs)
  const tick = readJson(join(dir, 'last-tick.json'));
  const pulse = readJson(join(dir, 'last-pulse.json'));
  let tickAt: string | null = null; let kpi: string | null = null;
  if (isObj(tick) && typeof tick.at === 'string') { tickAt = tick.at; kpi = typeof tick.kpiLine === 'string' ? tick.kpiLine : null; }
  if (isObj(pulse) && typeof pulse.at === 'string' && (!tickAt || pulse.at > tickAt)) {
    tickAt = pulse.at;
    if (Array.isArray(pulse.kpi)) {
      const subs = (pulse.kpi as unknown[]).filter(isObj);
      const bad = subs.filter(s => s.ok === false).map(s => String(s.agent ?? '?'));
      kpi = `subs breached ${bad.length}/${subs.length} (목표 0)${bad.length ? `: ${bad.join(',')}` : ''}`;
    }
  }
  const c = readJson(join(dir, 'elan-contract.json'));
  let last: string | null = null; let contract: string | null = null;
  if (isObj(c)) {
    const recs = Array.isArray(c.records) ? (c.records as unknown[]).filter(isObj) : [];
    const act = recs.find(r => r.kind === 'action');
    const miss = recs.find(r => r.kind === 'missing-organ' && r.source !== 'contract') ?? recs.find(r => r.kind === 'missing-organ');
    last = act ? `act ${String(act.organ)} ${String(act.target)} (${String(act.via)})` : miss ? `missing-organ ${String(miss.organ)}: ${String(miss.why).slice(0, 90)}` : null;
    const k = isObj(c.kpi) ? c.kpi : {};
    const n = (x: unknown): number => (typeof x === 'number' ? x : 0);
    contract = `defects ${n(k.defects)} (silence ${n(k.silence)} · blind ${n(k.blind)}${typeof k.observation_defects === 'number' ? ` · observation ${n(k.observation_defects)}` : ''}) · missing ${n(k.missing_organs)} · unobservable ${n(k.unobservable)} · acts ${n(k.actions)} · build ${typeof c.build === 'string' ? c.build.slice(0, 8) : '?'} @${typeof c.at === 'string' ? c.at.slice(11, 16) : '?'}Z`;
  }
  if (!last) {   // stall-elan bodies (run-doctor) write kpi-accountability.jsonl instead of elan-contract.json
    const tickRows = tailRows(join(dir, 'kpi-accountability.jsonl'), 40);
    const at = tickRows.at(-1)?.at;
    const same = tickRows.filter(r => r.at === at && typeof r.kpi === 'string');
    if (same.length) last = same.map(a => {
      const refs = Array.isArray(a.refs) ? (a.refs as unknown[]).map(String) : [];
      return `${String(a.kpi)} → ${String(a.verdict ?? '?')}${refs.length ? ` ${refs[0]}${refs.length > 1 ? ` (+${refs.length - 1})` : ''}` : ''}`;
    }).join(' · ');
  }
  if (!last) {
    const o = lastRow(join(dir, 'elan-outcomes.jsonl'));
    if (o && typeof o.key === 'string') last = `pick ${o.key} → ${String(o.result ?? '?')}${o.reason ? ` (${String(o.reason).slice(0, 60)})` : ''}`;
  }
  return { agent, brainDeclared: brainSpec, brainModel: b && typeof b.model === 'string' ? b.model : null, brainRuntime: b && typeof b.runtime === 'string' ? b.runtime : null, brainAt: b && typeof b.at === 'string' ? b.at : null,
    brainWhy, tickAt, kpi, last, contract };
}

/** The resident Elans = agents whose agent.yaml carries an `elan:` block (mode resident) under `agentsDir`. */
export function* residentElanDefinitions(agentsDir: string, parseYaml: (text: string) => unknown): Generator<{ id: string; doc: Obj }> {
  let ids: string[] = [];
  try { ids = readdirSync(agentsDir).filter(d => !d.startsWith('_')).sort(); } catch { ids = []; }
  for (const id of ids) {
    const p = join(agentsDir, id, 'agent.yaml');
    if (!existsSync(p)) continue;
    let doc: unknown = null;
    try { doc = parseYaml(readFileSync(p, 'utf8')); } catch { continue; }
    if (!isObj(doc) || !isObj(doc.elan)) continue;
    yield { id, doc };
  }
}

export function residentElanRows(stateRoot: string, agentsDir: string, parseYaml: (text: string) => unknown): ElanStatusRow[] {
  return Array.from(residentElanDefinitions(agentsDir, parseYaml), ({ id, doc }) =>
    elanStatusRow(id, join(stateRoot, 'loop-agents', id), doc.elan));
}

/** Human lines: one header line per Elan ⊕ indented detail lines. */
export function elanStatusLines(rows: readonly ElanStatusRow[], nowMs: number): string[] {
  const out: string[] = [];
  for (const r of rows) {
    const brain = r.brainModel ? `${r.brainModel}` : r.brainAt ? 'blocked' : '—';
    out.push(`${r.agent.padEnd(11)} brain ${r.brainDeclared ?? '—'} → ${brain}${r.brainRuntime ? ` [${r.brainRuntime}]` : ''} (${ago(r.brainAt, nowMs)})  tick ${ago(r.tickAt, nowMs)}  ${r.kpi ?? 'KPI —'}`);
    out.push(`${''.padEnd(11)} last: ${r.last ?? '—'}`);
    if (r.contract) out.push(`${''.padEnd(11)} contract: ${r.contract}`);
    if (r.brainWhy) out.push(`${''.padEnd(11)} brain route: ${r.brainWhy.slice(0, 220)}`);
  }
  return out;
}
