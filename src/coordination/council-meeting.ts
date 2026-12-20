// COORD-COUNCIL-TERRAIN-SIM C3 · E3 — the council meeting as a replayable scene: the terrain's red stages, the first short stage
// and the overdue prescriptions become the agenda; each attending coordinator brain speaks on its own items (utterance@1 · «no
// sentence without a number»); the chair decides and every decision is an Rx row (owner · door · due). Pure: no I/O, no clock.
// S: 12-16 the COS council line read seven reds and wrote no Rx · the 12-15 22:08 Rx sat folded for 23 h — every hourly review
//    read its signal «unmeasured», pushed the due by one window and never stepped up (reviewRx: unmeasured → re-due, no step).
// C: the meeting had a table but no agenda and no voices — what COS · GUARDIAN · BRD · DSP · OP said and decided was not a row,
//    so nobody could replay it, and an Rx could be re-dued forever without anyone above its owner hearing of it.
// Q: can a meeting be replayed from the ledgers — agenda from the terrain, utterances with evidence, decisions as Rx rows — and
//    does an Rx left open past its windows summon the next ladder holder?
// A: openAgenda folds terrain reds ⊕ pressure.first ⊕ blind stages ⊕ overdue Rx (summonOverdue · the age since the Rx's last step
//    counted in judgement windows = (1 + hold_when_improving) × due_min · each full window = one ladder step up, capped at the
//    ladder's last seat). runMeeting asks each attendee's brain (a port · the sim and the live default are the rule brains; an LLM
//    brain plugs in the same port) and refuses an utterance with no numeric evidence. The chair's decision is the Rx row.
// 세 얼굴: 관측 = council-scene@1 (agenda · utterances · refused) · 판단 근거 = each utterance's evidence[] · 수복과 인계 = decisions
//    (prescribe → owner door · summon → next ladder holder · measure → the blind stage's owner).
import type { CouncilRx } from '../kit/pipeline-council/index.js';
import type { Pressure } from './pressure.js';
import type { Evidence, Terrain } from './terrain.js';

export const ATTENDEES = ['COS', 'GUARDIAN', 'BRD', 'DSP', 'OP'] as const;
export const CHAIR = 'COS';

export type AgendaKind = 'first-short' | 'overdue-rx' | 'blind' | 'terrain-red';
export interface AgendaItem {
  id: string; kind: AgendaKind; stage: string; owner: string | null;
  /** who must hear this item — the stage owner, or the ladder holder an overdue Rx summons */
  summon: string | null;
  why: string; evidence: Evidence[];
  door?: string | null; due?: string | null; supplier?: string | null; rx?: string;
}
export type Act = 'open' | 'report' | 'supply' | 'object' | 'decide' | 'escalate';
export interface Utterance {
  schema: 'utterance@1'; seq: number; at: string; speaker: string; to: string | null; act: Act; item: string; text: string; evidence: Evidence[];
}
export interface Refused { speaker: string; item: string; text: string; why: string }
export interface Decision {
  item: string; kind: 'prescribe' | 'summon' | 'measure' | 'note'; stage: string;
  owner: string | null; door: string | null; due: string; supplier: string | null; rx?: string; why: string; evidence: Evidence[];
}
export interface CouncilScene {
  schema: 'council-scene@1'; at: string; chair: string; attendees: string[];
  agenda: AgendaItem[]; utterances: Utterance[]; refused: Refused[]; decisions: Decision[]; minutes: string;
}

/** What a brain says on one item — null = it does not speak. */
export interface Draft { act: Act; to?: string | null; text: string; evidence: Evidence[] }
export type Brain = (seat: string, item: AgendaItem, heard: readonly Utterance[]) => Draft | null;

// ── E3: an Rx open past its judgement windows summons the next ladder holder ─────────────────────────────────────────────────
export interface LadderPolicy { ladder: readonly string[]; dueMin: number; holdWhenImproving: number }
export interface Summon { rx: string; stage: string; owner: string; from: string; to: string; step: number; windows: number; windowMin: number; ageMin: number; why: string }
/** The age since the Rx last moved up (its open, else its last «step» event) counted in judgement windows. Each full window
 *  without a verified close is one step up — an «unmeasured» review or a fold does not reset the clock (12-15 22:08 · 23 h). */
export function summonOverdue(rx: readonly CouncilRx[], p: LadderPolicy, now: Date): Summon[] {
  const windowMin = (1 + p.holdWhenImproving) * p.dueMin;
  const out: Summon[] = [];
  for (const r of rx) {
    if (r.status !== 'open') continue;
    const lastStep = [...r.history].reverse().find(h => h.event === 'step' || h.event === 'open');
    const since = Date.parse(lastStep?.at ?? r.opened);
    if (!Number.isFinite(since)) continue;
    const ageMin = Math.floor((now.getTime() - since) / 60_000);
    const windows = Math.floor(ageMin / windowMin);
    if (windows < 1) continue;
    const step = Math.min(r.step + windows, p.ladder.length - 1);
    if (step === r.step) continue;   // already at the last seat — the card is on its desk
    const to = p.ladder[step] === 'owner' ? r.owner : p.ladder[step]!;
    const unmeasured = r.history.filter(h => h.event === 'unmeasured').length;
    out.push({ rx: r.id, stage: r.stage, owner: r.owner, from: r.holder, to, step, windows, windowMin, ageMin,
      why: `Rx ${r.signal} open ${ageMin} min (${windows} window(s) of ${windowMin} min) on step ${r.step}${unmeasured ? ` · ${unmeasured} unmeasured review(s) re-dued it` : ''} → ${to}` });
  }
  return out;
}

// ── agenda ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export function openAgenda(terrain: Terrain, pressure: Pressure | null, summons: readonly Summon[]): AgendaItem[] {
  const items: AgendaItem[] = [];
  const order = terrain.stages.map(s => s.id);
  const pos = (stage: string) => { const i = order.indexOf(stage); return i < 0 ? order.length : i; };
  // overdue Rx first: a prescription nobody closed outranks a new one (the 23 h fold)
  for (const s of summons) items.push({ id: `rx:${s.rx}`, kind: 'overdue-rx', stage: s.stage, owner: s.owner, summon: s.to, why: s.why, rx: s.rx,
    evidence: [{ signal: 'rx_open_min', value: s.ageMin, target: s.windowMin, unit: 'min', source: 'cos/council/state', measuredAt: null, ref: s.rx }] });
  // computePressure only builds a prescription for an owned shortage.
  const short = pressure?.rows.find(row => row.state === 'short');
  const f = pressure?.first ?? (short && !short.owner ? { ...short, door: null, due: null, supplier: null } : null);
  if (f) {
    items.push({ id: `short:${f.stage}`, kind: 'first-short', stage: f.stage, owner: f.owner, summon: f.owner, why: f.why, evidence: f.evidence,
      door: f.door, due: f.due, supplier: f.supplier });
  }
  for (const b of pressure?.blind ?? []) items.push({ id: `blind:${b.stage}`, kind: 'blind', stage: b.stage, owner: b.owner, summon: b.owner, why: b.why,
    evidence: [{ signal: `${b.stage}.measured`, value: 0, target: 1, unit: 'count', source: 'pressure', measuredAt: null, ref: null }] });
  for (const s of terrain.stages) {
    if (s.state !== 'red' || items.some(i => i.stage === s.id && i.kind !== 'overdue-rx')) continue;
    // a terrain red carries its own numbers: the signals' live evidence, else the count of its reds (structure is a number too)
    const ev = s.pressure.map(p => p.evidence).filter((e): e is Evidence => !!e && e.value !== null);
    items.push({ id: `red:${s.id}`, kind: 'terrain-red', stage: s.id, owner: s.owner, summon: s.owner, why: s.reds.map(r => r.kind).join(','),
      evidence: ev.length ? ev : [{ signal: `${s.id}.terrain_reds`, value: s.reds.length, target: 0, unit: 'count', source: 'terrain', measuredAt: null, ref: s.reds.map(r => r.kind).join(',') }] });
  }
  const rank: Record<AgendaKind, number> = { 'overdue-rx': 0, 'first-short': 1, blind: 2, 'terrain-red': 3 };
  return items.sort((a, b) => rank[a.kind] - rank[b.kind] || pos(a.stage) - pos(b.stage));
}

// ── utterance lint: «no sentence without a number» ──────────────────────────────────────────────────────────────────────────
export function utteranceRefusal(d: Draft): string | null {
  if (!d.text.trim()) return 'empty utterance';
  if (!d.evidence.length) return 'no evidence';
  if (d.evidence.some(e => !e.signal || !e.unit)) return 'evidence without signal or unit';
  if (!d.evidence.some(e => typeof e.value === 'number' && Number.isFinite(e.value))) return 'no measured number';
  if (!/\d/u.test(d.text)) return 'no number in text';
  return null;
}

// ── rule brains: the deterministic voice of each coordinator (the sim's and the live default · an LLM brain plugs in the same port)
const fmt = (e: Evidence) => `${e.signal} ${e.value ?? '?'}${e.unit === 'count' ? '' : e.unit}${e.target !== null ? ` / ${e.target}` : ''}`;
export const ruleBrain: Brain = (seat, item, heard) => {
  const nums = item.evidence.filter(e => e.value !== null);
  const said = (s: string) => heard.some(u => u.item === item.id && u.speaker === s);
  if (seat === CHAIR && !said(CHAIR)) return { act: 'open', to: item.summon, text: `[안건 ${item.id}] ${item.stage} — ${item.why} · ${nums.map(fmt).join(' · ')}`, evidence: item.evidence };
  if (seat === item.owner && seat !== CHAIR) return { act: 'report', to: CHAIR, text: `${item.stage} 주인 ${seat}: ${nums.map(fmt).join(' · ') || '측정 없음'}`, evidence: item.evidence };
  if (seat === 'GUARDIAN' && item.supplier === 'GUARDIAN') {
    const room = item.evidence.find(e => /room|slot|worker/u.test(e.signal));
    return room ? { act: 'supply', to: item.owner, text: `수호자: ${fmt(room)} — 방이 한계, 공급을 연다`, evidence: [room] } : null;
  }
  if (seat === 'OP' && item.kind === 'overdue-rx' && item.summon === 'OP') return { act: 'escalate', to: item.owner, text: `OP: ${item.why}`, evidence: item.evidence };
  return null;
};

export interface MeetingInput {
  terrain: Terrain; pressure: Pressure | null; summons: readonly Summon[]; now: Date; dueMin: number;
  brains?: Readonly<Record<string, Brain>>; attendees?: readonly string[];
}
export function runMeeting(inp: MeetingInput): CouncilScene {
  const at = inp.now.toISOString();
  const due = new Date(inp.now.getTime() + inp.dueMin * 60_000).toISOString();
  const attendees = [...(inp.attendees ?? ATTENDEES)];
  const agenda = openAgenda(inp.terrain, inp.pressure, inp.summons);
  const utterances: Utterance[] = []; const refused: Refused[] = []; const decisions: Decision[] = [];
  const doorOf = (stage: string) => inp.terrain.stages.find(s => s.id === stage)?.doors ?? [];
  function speak(speaker: string, item: AgendaItem, d: Draft): boolean {
    const why = utteranceRefusal(d);
    if (why) {
      refused.push({ speaker, item: item.id, text: d.text, why });
      return false;
    }
    utterances.push({ schema: 'utterance@1', seq: utterances.length + 1, at, speaker, to: d.to ?? null,
      act: d.act, item: item.id, text: d.text, evidence: d.evidence });
    return true;
  }
  for (const item of agenda) {
    for (const seat of attendees) {
      const brain = inp.brains?.[seat] ?? ruleBrain;
      const d = brain(seat, item, utterances);
      if (!d) continue;
      speak(seat, item, d);
    }
    const base = { item: item.id, stage: item.stage, evidence: item.evidence, due };
    const dec: Decision = item.kind === 'first-short' && item.owner
      ? { ...base, kind: 'prescribe', owner: item.owner, door: item.door ?? null, due: item.due ?? due, supplier: item.supplier ?? null, why: item.why }
      : item.kind === 'overdue-rx'
        ? { ...base, kind: 'summon', owner: item.summon, door: item.summon === 'OP' ? 'op-card' : 'eln msg post', supplier: null, rx: item.rx, why: item.why }
        : item.kind === 'blind'
          ? { ...base, kind: 'measure', owner: item.owner, door: doorOf(item.stage)[0] ?? null, supplier: null, why: `measure ${item.stage} — ${item.why}` }
          : { ...base, kind: item.owner ? 'measure' : 'note', owner: item.owner, door: doorOf(item.stage)[0] ?? null, supplier: null, why: item.why };
    const accepted = speak(CHAIR, item, { act: 'decide', to: dec.owner, evidence: item.evidence,
      text: `Decision ${dec.kind} → ${dec.owner ?? 'unassigned'} · door ${dec.door ?? '-'} · due ${dec.due}${dec.supplier ? ` · supplier ${dec.supplier}` : ''}` });
    if (accepted) decisions.push(dec);
  }
  const minutes = decisions.map(d => `${d.kind}:${d.stage}→${d.owner ?? '?'}`).join(' · ') || '안건 없음';
  return { schema: 'council-scene@1', at, chair: CHAIR, attendees, agenda, utterances, refused, decisions, minutes };
}

/** The ledger rows of one meeting: one scene row (the minutes) ⊕ one row per utterance — the shapes the replay reads back. */
type SceneRow = Omit<CouncilScene, 'utterances'> & { meetingId: string };
type VoiceRow = Utterance & { meetingId: string };

export function sceneRows({ utterances, ...minutes }: CouncilScene, meetingId: string): { scene: SceneRow; utterances: VoiceRow[] } {
  return { scene: { ...minutes, meetingId }, utterances: utterances.map(u => ({ ...u, meetingId })) };
}

export function replayMeeting({ meetingId, ...scene }: SceneRow, rows: readonly VoiceRow[]): CouncilScene {
  const utterances = rows.filter(row => row.meetingId === meetingId)
    .sort((a, b) => a.seq - b.seq)
    .map(({ meetingId: _, ...utterance }) => utterance);
  return { ...scene, utterances };
}
