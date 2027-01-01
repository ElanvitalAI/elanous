// COORD-COUNCIL-TERRAIN-SIM C1 · E2 — the pipeline terrain map (지형도), folded from what the code, the policies and the ledgers
// already say. No terrain is written by hand: this file has no I/O and no table of its own.
// S: 12-16 live — the COS council line read «🔴준비칸 → ⚪claim(unmeasured) → ⚪구현(unmeasured) → ·PR → 🟢리뷰 → ⚪pregate(unmeasured)
//    → 🔴판정 → 🔴착지» · its Rx folded for 23 h · the bottleneck doctor emitted ~30 metrics of which the council heard a third.
// C: every organ grew its own signals and doors without a map of who reads them — three stages blind (one CLI source timed out),
//    PR with no signal and no owner, and nobody could tell which emitted signal reached no coordinator.
// Q: what does each stage emit (pressure), what does its owner answer to (readiness), which door opens it, who reads each signal —
//    and where is the map red?
// A: buildTerrain folds pipeline-council.yaml (stages · signals · sources) ⊕ liaison-map.yaml rnr (A = owner · action_rights = doors)
//    ⊕ cos-capacity.yaml doctor checks ⊕ the consumer scan of graphs/ ⊕ (live) the doctor's last observation keys and the council's
//    last minutes table. Red = a stage with no pressure signal · no owner · no door · unmeasured (E2: never silent) · and an orphan
//    signal = emitted, heard by no council signal and no doctor check.
// 세 얼굴: 관측 = terrain.json (eln fed terrain --write) · 판단 근거 = the stage reds with their why · 수복과 인계 = the stage owner
//    (rnr A) and its doors — the pressure calc (./pressure.ts) opens the first short stage at that owner's door.
import type { CouncilPolicy, StageRow } from '../kit/pipeline-council/index.js';

export interface RnrDomain { A?: string; kind?: string; kpis?: string[]; action_rights?: { commands?: string[] } }
export interface DoctorCheck { stage: string; liaison?: string }
export interface TerrainInputs {
  council: CouncilPolicy;
  domains: Readonly<Record<string, RnrDomain>>;
  actors: ReadonlySet<string>;
  /** cos-capacity.yaml doctor.checks (the doctor's own stage words · mapped through council.doctor_stage_map) */
  doctorChecks: Readonly<Record<string, DoctorCheck>>;
  /** signal token → files (graphs/**) that read it, producers excluded */
  consumers: Readonly<Record<string, readonly string[]>>;
  /** live: keys of the doctor's last observation metrics (the emitted pressure signals) · absent = not read */
  emitted?: readonly string[];
  /** live: the council's last minutes table (measured state per stage) · absent = not read */
  lastTable?: readonly StageRow[];
  /** live: the doctor's last observation (values for evidence) */
  doctor?: DoctorReading;
  /** live: council sources that could not be read at the last meeting */
  unreadable?: readonly string[];
}

/** One evidence number — the utterance@1 evidence[] item (signal · value · target · source · ref) ⊕ unit · measuredAt.
 *  «No sentence without a number»: a council utterance cites these, never a bare signal name. value null = unmeasured. */
export interface Evidence { signal: string; value: number | null; target: number | null; unit: string; source: string; measuredAt: string | null; ref: string | null }
export const unitOf = (key: string): string => (/_per_hour$|PerH$/u.test(key) ? '/h' : /_min$|Min$/u.test(key) ? 'min' : /_ratio$|_share$/u.test(key) ? 'ratio' : /_sec$/u.test(key) ? 's' : 'count');
/** The doctor's last observation as a reading for evidence (live) — at · metrics · the ledger ref. */
export interface DoctorReading { at: string | null; metrics: Readonly<Record<string, unknown>>; ref: string }

export type RedKind = 'no-signal' | 'no-owner' | 'no-door' | 'unmeasured' | 'unowned-signal' | 'split-signal';
export interface TerrainRed { kind: RedKind; why: string }
export interface TerrainSignal {
  id: string; from: 'council' | 'doctor'; domain: string | null; owner: string | null;
  sources: string[]; consumers: string[]; measured: 'red' | 'green' | 'unmeasured' | null;
  /** live: the number behind the signal (first condition) · null = no live reading */
  evidence: Evidence | null;
}
export interface TerrainStage {
  id: string; label: string; owner: string | null; domains: string[];
  pressure: TerrainSignal[]; readiness: string[]; doors: string[];
  state: 'red' | 'green'; reds: TerrainRed[];
}
export interface OrphanSignal { signal: string; producer: string; consumers: string[]; why: string }
/** One coordinator's own square of the map (C4 · the context-card generator reads this key): the stages it owns, the pressure it
 *  must hear (incl. signals of other stages that name its domain), its doors and readiness KPIs, and the reds it holds. */
export interface OwnerSquare { stages: string[]; signals: string[]; doors: string[]; readiness: string[]; reds: string[] }
export interface Terrain {
  schema: 'coord-terrain@1'; at: string;
  stages: TerrainStage[]; orphans: OrphanSignal[];
  byOwner: Record<string, OwnerSquare>;
  counts: { stages: number; redStages: number; orphanSignals: number; unmeasuredStages: number; noOwnerStages: number; noDoorStages: number };
  line: string;
}

const uniq = <T>(xs: readonly T[]): T[] => [...new Set(xs)];
/** A metric key family: `organ_stalled:DSP` → `organ_stalled:*` (one signal, many subjects). */
export const familyOf = (key: string): string => (key.includes(':') ? `${key.split(':')[0]}:*` : key);

function signalSources(c: CouncilPolicy['signals'][number]): string[] {
  return uniq(c.all.map(x => x.measure.path ? `${x.measure.source}:${x.measure.path}` : x.measure.source));
}

/** Every token the council's signals read (measure paths · binding · impact · exclusions) — what the meeting can hear. */
export function councilHears(council: CouncilPolicy): Set<string> {
  const heard = new Set<string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if ((k === 'path' || k === 'below_path') && typeof x === 'string') {
        const leaf = x.replace(/^metrics\./u, '').split('.').at(-1)!.replace(/\[.*$/u, '');
        heard.add(leaf); heard.add(x.replace(/^metrics\./u, ''));
      } else walk(x);
    }
  };
  for (const s of council.signals) { heard.add(s.id); walk(s); }
  return heard;
}

const numOr = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** The evidence of a council signal's first condition from the doctor reading (other sources: value null · named). */
export function councilEvidence(c: CouncilPolicy['signals'][number], doc: DoctorReading | undefined): Evidence | null {
  if (!doc) return null;
  const cond = c.all[0]!;
  const m = cond.measure;
  const key = m.path?.replace(/^metrics\./u, '') ?? m.source;
  const fromDoctor = m.source === 'doctor' && !!m.path?.startsWith('metrics.');
  const value = fromDoctor ? numOr(doc.metrics[key]) : null;
  const b = cond.red;
  const target = b.below_path ? numOr(doc.metrics[b.below_path.replace(/^metrics\./u, '')]) : b.at_least ?? b.at_most ?? null;
  return { signal: c.id, value, target, unit: unitOf(key), source: fromDoctor ? 'doctor' : m.source,
    measuredAt: fromDoctor ? doc.at : null, ref: fromDoctor ? doc.ref : null };
}

export function buildTerrain(inp: TerrainInputs, now: Date): Terrain {
  const { council, domains } = inp;
  const ownerOf = (domain: string | null | undefined) => (domain ? domains[domain]?.A ?? null : null);
  const stageOfDoctor = (word: string) => council.doctor_stage_map[word] ?? word;
  const measuredBySignal = new Map<string, TerrainSignal['measured']>();
  for (const row of inp.lastTable ?? []) {
    for (const id of row.red) measuredBySignal.set(id, 'red');
    for (const id of row.unmeasured) measuredBySignal.set(id, 'unmeasured');
  }
  const stages: TerrainStage[] = council.stages.map(st => {
    const pressure: TerrainSignal[] = council.signals.filter(s => s.stage === st.id).map(s => ({
      id: s.id, from: 'council', domain: s.domain, owner: ownerOf(s.domain), sources: signalSources(s),
      consumers: [...(inp.consumers[s.id] ?? [])],
      measured: inp.lastTable ? measuredBySignal.get(s.id) ?? 'green' : null,
      evidence: councilEvidence(s, inp.doctor),
    }));
    const checkDomains: string[] = [];
    const split: string[] = [];
    for (const [id, c] of Object.entries(inp.doctorChecks)) {
      if (stageOfDoctor(c.stage) !== st.id) continue;
      if (c.liaison) checkDomains.push(c.liaison);   // the doctor's liaison domain is a door of this stage even when the council names the signal too
      if (pressure.some(p => p.id === id)) continue;
      const elsewhere = council.signals.find(s => s.id === id && s.stage !== st.id);
      // the same signal read at two stages by two organs — they grew apart (the doctor's word maps here, the council puts it there)
      if (elsewhere) { split.push(`${id}: doctor reads it at ${st.id}${c.liaison ? ` (${c.liaison})` : ' (no liaison)'} · council at ${elsewhere.stage} (${elsewhere.domain})`); continue; }
      pressure.push({ id, from: 'doctor', domain: c.liaison ?? null, owner: ownerOf(c.liaison), sources: [`doctor:metrics.${id}`],
        consumers: [...(inp.consumers[id] ?? [])], measured: null,
        evidence: inp.doctor ? { signal: id, value: numOr(inp.doctor.metrics[id]), target: null, unit: unitOf(id), source: 'doctor', measuredAt: inp.doctor.at, ref: inp.doctor.ref } : null });
    }
    const stageDomains = uniq([...pressure.map(p => p.domain), ...checkDomains].filter((d): d is string => !!d && !!domains[d]));
    // owner = the rnr A of the domain that carries the stage's own name, else of the first signal's domain (the council's own rule · foldTable).
    // A signal about something wider may stand first for its tie order: HQ's load at pregate made GUARDIAN the owner of the gate desk's stage (12-29).
    const owner = ownerOf(domains[st.id] ? st.id : domains[st.label] ? st.label : pressure[0]?.domain);
    const doors = uniq(stageDomains.flatMap(d => domains[d]?.action_rights?.commands ?? []));
    const readiness = uniq(stageDomains.flatMap(d => domains[d]?.kpis ?? []));
    const reds: TerrainRed[] = [];
    for (const p of pressure.filter(x => !x.owner)) reds.push({ kind: 'unowned-signal', why: `${p.id} (${p.from}): no liaison domain — its pressure reaches no owner` });
    for (const why of split) reds.push({ kind: 'split-signal', why });
    if (!pressure.length) reds.push({ kind: 'no-signal', why: `${st.label}: no council signal and no doctor check names this stage — it cannot raise pressure` });
    if (!owner) reds.push({ kind: 'no-owner', why: `${st.label}: no rnr domain A owns this stage` });
    else if (!inp.actors.has(owner)) reds.push({ kind: 'no-owner', why: `${st.label}: owner ${owner} is not a liaison-map actor` });
    if (!doors.length) reds.push({ kind: 'no-door', why: `${st.label}: no action_rights command on ${stageDomains.join('·') || 'any domain'} — nobody can open it` });
    const row = inp.lastTable?.find(r => r.id === st.id);
    // E2: unmeasured is red — a stage whose every council signal was unreadable at the last meeting does not stay silent
    // a stage with ANY signal unmeasured is red too (partial blindness is not green)
    if (row && row.unmeasured.length) {
      const why = row.unmeasured.join(',');
      const src = uniq(council.signals.filter(s => row.unmeasured.includes(s.id)).flatMap(s => s.all.map(c => c.measure.source)))
        .filter(s => !inp.unreadable || inp.unreadable.includes(s));
      const minutes = inp.unreadable?.includes('council-minutes') ? ' (council minutes unreadable)' : '';
      reds.push({ kind: 'unmeasured', why: `${st.label}: ${why} unmeasured at the last meeting${minutes || (src.length ? ` (source ${src.join('·')} unreadable)` : '')}` });
    }
    return { id: st.id, label: st.label, owner, domains: stageDomains, pressure, readiness, doors, state: reds.length ? 'red' : 'green', reds };
  });

  const heard = councilHears(council);
  for (const id of Object.keys(inp.doctorChecks)) heard.add(id);
  const orphans: OrphanSignal[] = [];
  for (const family of uniq((inp.emitted ?? []).filter(k => !k.startsWith('target:')).map(familyOf))) {
    const bare = family.replace(/:\*$/u, '');
    if (heard.has(family) || heard.has(bare)) continue;
    const consumers = [...(inp.consumers[bare] ?? [])];
    orphans.push({ signal: family, producer: 'bottleneck-doctor', consumers,
      why: consumers.length ? `emitted · read only by ${consumers.length} file(s) outside the council and the doctor checks` : 'emitted · no reader' });
  }
  const counts = {
    stages: stages.length, redStages: stages.filter(s => s.state === 'red').length, orphanSignals: orphans.length,
    unmeasuredStages: stages.filter(s => s.reds.some(r => r.kind === 'unmeasured')).length,
    noOwnerStages: stages.filter(s => s.reds.some(r => r.kind === 'no-owner')).length,
    noDoorStages: stages.filter(s => s.reds.some(r => r.kind === 'no-door')).length,
  };
  return { schema: 'coord-terrain@1', at: now.toISOString(), stages, orphans, byOwner: ownerSquares(stages), counts, line: terrainLine(stages, orphans.length) };
}

export function ownerSquares(stages: readonly TerrainStage[]): Record<string, OwnerSquare> {
  const out: Record<string, OwnerSquare> = {};
  const sq = (o: string) => (out[o] ??= { stages: [], signals: [], doors: [], readiness: [], reds: [] });
  for (const s of stages) {
    if (s.owner) {
      const q = sq(s.owner);
      q.stages.push(s.id); q.doors = uniq([...q.doors, ...s.doors]); q.readiness = uniq([...q.readiness, ...s.readiness]);
      q.reds.push(...s.reds.map(r => `${s.id}:${r.kind}`));
    }
    for (const p of s.pressure) if (p.owner) { const q = sq(p.owner); if (!q.signals.includes(p.id)) q.signals.push(p.id); }
  }
  return out;
}

export function terrainLine(stages: readonly TerrainStage[], orphans: number): string {
  return `${stages.map(s => `${s.state === 'red' ? '🔴' : '🟢'}${s.label}${s.owner ? `→${s.owner}` : ''}${s.reds.length ? `(${s.reds.map(r => r.kind).join(',')})` : ''}`).join(' → ')} · 고아 신호 ${orphans}`;
}
