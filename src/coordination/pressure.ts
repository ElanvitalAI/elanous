// COORD-COUNCIL-TERRAIN-SIM C2 (⊕ CAPACITY-FORECAST-PREWARM 12-09 — the forecast half, pure) — from the phase target (lands/h) to
// the need of every stage, and the first stage that falls short, opened at its owner's door with a due time.
// S: 12-16 seven incidents, each blamed on the wrong stage or on nobody: a hand asking for work counted as «stalled» · the spot
//    graph read the latest request only · BRD measured against the YAML 50 while the phase said 30 · pregate «steady» with
//    room 0. The 12-09 decision «forecast each stage's digestion and pre-warm» had a design and no code.
// C: the need of a stage was never computed — each organ compared its own number with its own threshold.
// Q: given the target in force, how many ready cells/h · hands · gate slots · spot workers does each stage need, and which stage
//    is short first?
// A: need(stage) = target ÷ yieldToLand(stage) (the share of that stage's output that ends as a land · measured · unmeasured =
//    1, a lower bound, flagged) · resource units = need × minutes-per-unit ÷ 60. The first short stage in pipeline order gets one
//    Rx row (owner = terrain owner · door = its first action_rights command · supplier = GUARDIAN when room is the bound).
//    A stage that cannot be measured is red («blind») and named — never skipped as green (E2).
// 세 얼굴: 관측 = the rows (need · rate · units · gap) · 판단 근거 = the why string per row · 수복과 인계 = the Rx (owner · door · due).

import type { Evidence } from './terrain.js';

export interface TargetInForce { landsPerHour: number; source: 'phase' | 'standing' }
/** The phase target wins over the standing YAML (incident ④ — BRD measured against 50 while the phase said 30). */
export function resolveTarget(phase: number | null | undefined, standing: number): TargetInForce {
  return typeof phase === 'number' && Number.isFinite(phase) && phase > 0 ? { landsPerHour: phase, source: 'phase' } : { landsPerHour: standing, source: 'standing' };
}

export interface StageResource {
  name: string;
  /** units held now (hands · slots · workers) · null = unmeasured */
  have: number | null;
  /** minutes one unit spends per flow item (service time) · null = unmeasured */
  perItemMin: number | null;
  /** units that can still be added without a new machine (desk room) · 0 = room is the bound · null = unknown */
  room?: number | null;
  /** units demanded by requests (sustained · see sustainedDemand) — overrides the flow-derived need when larger */
  demanded?: number | null;
}
export interface StageFacts {
  stage: string;
  /** items/h this stage passes downstream · null = unmeasured */
  ratePerH: number | null;
  /** share of this stage's output that ends as a land (0..1] · null = unmeasured (need is then a lower bound) */
  yieldToLand?: number | null;
  /** items waiting in front of the stage that nobody serves (asking hands · queued gates) — a stock with no flow is short */
  unanswered?: number | null;
  resource?: StageResource;
  /** evidence naming (utterance@1): the signal behind ratePerH · behind unanswered · where/when it was read */
  rateSignal?: string; waitSignal?: string; source?: string; measuredAt?: string | null; ref?: string | null;
}
export interface StageOwner { owner: string | null; doors: readonly string[] }

export interface PressureRow {
  stage: string; owner: string | null; state: 'short' | 'ok' | 'blind';
  needPerH: number; ratePerH: number | null; yieldMeasured: boolean;
  needUnits: number | null; haveUnits: number | null; gap: number | null; why: string;
  /** the numbers behind the row — {signal, value, target, unit, source, measuredAt, ref} (target = this stage's need) */
  evidence: Evidence[];
}
export interface PressureRx { stage: string; owner: string; door: string | null; supplier: string | null; due: string; why: string; evidence: Evidence[] }
export interface Pressure {
  target: TargetInForce; rows: PressureRow[];
  first: PressureRx | null;
  /** blind stages in front of the first short one — each owes a measurement (E2) */
  blind: { stage: string; owner: string | null; why: string }[];
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const READ_VERB = /\s(list|status|show|who|find|capacity|facts|wait-list)$/u;
/** The door an Rx opens = the owner's first acting command (read verbs and the plain mail post are not doors) · mail as the last resort. */
export function actingDoor(doors: readonly string[]): string | null {
  return doors.find(d => !READ_VERB.test(d) && d !== 'eln msg post') ?? (doors.includes('eln msg post') ? 'eln msg post' : doors[0] ?? null);
}

export function computePressure(input: {
  target: TargetInForce; order: readonly string[]; facts: readonly StageFacts[];
  owners: Readonly<Record<string, StageOwner>>; dueMin: number; now: Date; supplier: string;
}): Pressure {
  const rows: PressureRow[] = [];
  for (const stage of input.order) {
    const f = input.facts.find(x => x.stage === stage);
    const owner = input.owners[stage]?.owner ?? null;
    if (!f) continue;   // a stage with no facts row is not part of this forecast (the terrain map shows it)
    const yieldMeasured = typeof f.yieldToLand === 'number' && f.yieldToLand > 0;
    const needPerH = input.target.landsPerHour / (yieldMeasured ? Math.min(1, f.yieldToLand!) : 1);
    const res = f.resource;
    const flowUnits = res && res.perItemMin !== null ? (needPerH * res.perItemMin) / 60 : null;
    const needUnits = res ? (res.demanded != null || flowUnits !== null ? Math.max(res.demanded ?? 0, flowUnits ?? 0) : null) : null;
    const haveUnits = res?.have ?? null;
    const why: string[] = [];
    let short = false; let blind = false;
    if (f.ratePerH === null && f.unanswered == null && (!res || haveUnits === null || needUnits === null)) blind = true;
    if (f.ratePerH !== null && f.ratePerH < needPerH) { short = true; why.push(`rate ${r1(f.ratePerH)}/h < need ${r1(needPerH)}/h`); }
    if ((f.unanswered ?? 0) > 0) { short = true; why.push(`${f.unanswered} waiting unanswered`); }
    if (res && needUnits !== null && haveUnits !== null && haveUnits < needUnits) {
      short = true;
      why.push(`${res.name} ${haveUnits} < need ${r1(needUnits)}${res.room === 0 ? ' · room 0' : ''}`);
    }
    if (!yieldMeasured) why.push('yield unmeasured (need is a lower bound)');
    const state: PressureRow['state'] = short ? 'short' : blind ? 'blind' : 'ok';
    if (blind && !short) why.unshift('unmeasured — red, not green');
    const at = { source: f.source ?? 'facts', measuredAt: f.measuredAt ?? null, ref: f.ref ?? null };
    const evidence: Evidence[] = [];
    if (f.ratePerH !== null || f.rateSignal) evidence.push({ signal: f.rateSignal ?? `${stage}.rate`, value: f.ratePerH, target: r1(needPerH), unit: '/h', ...at });
    if (f.unanswered != null || f.waitSignal) evidence.push({ signal: f.waitSignal ?? `${stage}.waiting`, value: f.unanswered ?? null, target: 0, unit: 'count', ...at });
    if (res) evidence.push({ signal: res.name, value: haveUnits, target: needUnits === null ? null : r1(needUnits), unit: 'units', ...at });
    rows.push({ evidence, stage, owner, state, needPerH: r1(needPerH), ratePerH: f.ratePerH, yieldMeasured,
      needUnits: needUnits === null ? null : r1(needUnits), haveUnits, gap: needUnits !== null && haveUnits !== null ? r1(needUnits - haveUnits) : null,
      why: why.join(' · ') || 'meets need' });
  }
  const firstRow = rows.find(r => r.state === 'short');
  const blind = rows.slice(0, firstRow ? rows.indexOf(firstRow) : rows.length).filter(r => r.state === 'blind')
    .map(r => ({ stage: r.stage, owner: r.owner, why: r.why }));
  let first: PressureRx | null = null;
  if (firstRow?.owner) {
    const f = input.facts.find(x => x.stage === firstRow.stage)!;
    const roomBound = f.resource?.room === 0 && firstRow.gap !== null && firstRow.gap > 0;
    first = { stage: firstRow.stage, owner: firstRow.owner, door: actingDoor(input.owners[firstRow.stage]?.doors ?? []),
      supplier: roomBound ? input.supplier : null,
      due: new Date(input.now.getTime() + input.dueMin * 60_000).toISOString(),
      why: `target ${input.target.landsPerHour}/h (${input.target.source}) · ${firstRow.why}`, evidence: firstRow.evidence };
  }
  return { target: input.target, rows, first, blind };
}

/** Incident ② — the demand a capacity door should answer is the sustained one over its window, not the latest request:
 *  the median of the window's samples (a single trailing 0 or spike does not move it). Empty window = null. */
export function sustainedDemand(samples: readonly number[]): number | null {
  if (!samples.length) return null;
  const s = [...samples].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export interface HandRow { id: string; holdsCell: boolean; workNextAgeMin: number | null; progressAgeMin: number | null; pane: boolean }
/** Incident ① — a hand census by what the hand does, not by whether a pane is found: asking (work-next inside the window, no
 *  cell) = claim demand the claim stage owes · stalled = holds a cell with no progress past the stall line · a missing pane alone
 *  is neither (the hand may live on a remote body). */
export function handCensus(hands: readonly HandRow[], askWindowMin: number, stallMin: number): { asking: string[]; stalled: string[] } {
  const asking = hands.filter(h => !h.holdsCell && h.workNextAgeMin !== null && h.workNextAgeMin <= askWindowMin).map(h => h.id);
  const stalled = hands.filter(h => h.holdsCell && (h.progressAgeMin ?? 0) >= stallMin).map(h => h.id);
  return { asking, stalled };
}
