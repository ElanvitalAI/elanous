import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export interface AvTreatment { id: string; engine: string; recipe: unknown }
export interface AvAsk {
  rights: 'owned' | 'consented';
  audio: string;
  durationMs: number;
  beatsMs: number[];
  treatments: [AvTreatment, AvTreatment];
}
/** cutsMs is ordered by the same event index as beatsMs, not nearest-neighbor matching. */
export interface AvRender { audio: string; video: string; cutsMs: number[] }
export interface AvEvidence { treatment: string; atMs: number; cutMs: number; offsetMs: number }
export interface AvReview {
  audioSupported: boolean;
  degraded?: string;
  events: AvEvidence[];
}
/** Pending adapter landing: no direct paid client here. Implementations must enforce its shared spend meter. */
export interface AvPorts {
  render(treatment: AvTreatment, audio: string): Promise<AvRender>;
  perceive(request: {
    node: 'perceive.av'; mode: 'subscription-frames' | 'flagged-av';
    audio: string; renders: AvRender[]; spans: { startMs: number; endMs: number }[];
    criteria: string; spendMeter: string;
  }): Promise<AvReview>;
}
export function loadAvPolicy() {
  const p = parse(readFileSync(new URL('../../../graphs/policies/weave-play-av.yaml', import.meta.url), 'utf8'));
  const positive = (v: unknown) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error('Invalid AV policy');
    return v;
  };
  if (p.version !== 1 || !Array.isArray(p.denied_engines) || !p.allowed_engines || typeof p.spend_meter !== 'string') throw new Error('Invalid AV policy');
  const duration = positive(p.max_duration_ms);
  return { tolerance: Math.min(positive(p.pacing_tolerance_ms), duration), duration,
    maxEvents: Math.max(1, Math.floor(positive(p.max_events))), allowed: p.allowed_engines as Record<string, string>,
    denied: p.denied_engines as string[], spendMeter: p.spend_meter as string };
}

/** Real Play comparison entry: renderers produce media; perception reviews it, never renders it. */
export async function compareAv(value: unknown, ports?: AvPorts) {
  const p = loadAvPolicy();
  const handoff = (reason: string) => ({ status: 'needs-human' as const, reason, winner: null, evidence: [] as AvEvidence[] });
  const a = value as AvAsk;
  if (!a || !['owned', 'consented'].includes(a.rights)) return handoff('Only owned or explicitly consented content is accepted.');
  const times = (v: unknown): v is number[] => Array.isArray(v) && v.length > 0 && v.length <= p.maxEvents &&
    v.every((n, i) => Number.isFinite(n) && n >= 0 && n < a.durationMs && (i === 0 || n > v[i - 1]));
  if (typeof a.audio !== 'string' || !a.audio.trim() || !Number.isFinite(a.durationMs) || a.durationMs <= 0 || a.durationMs > p.duration ||
    !times(a.beatsMs) || !Array.isArray(a.treatments) || a.treatments.length !== 2 ||
    a.treatments.some(t => !t || typeof t.id !== 'string' || !t.id.trim() || typeof t.engine !== 'string') ||
    a.treatments[0].id === a.treatments[1].id) return handoff('Invalid comparison input.');
  for (const t of a.treatments) {
    const engine = t.engine.trim().toLowerCase().replace(/\s+/g, '-');
    if (p.denied.includes(engine) || !Object.hasOwn(p.allowed, engine)) return handoff(`Engine license refused: ${t.engine}`);
  }
  if (!ports) return handoff('Render/perceive.av adapter unavailable. Attach the reviewed adapter and retry.');
  const criteria = 'Cut alignment by shared event index to the same audio beats; smaller absolute offset is better. No difference within tolerance.';
  try {
    const renders: AvRender[] = [];
    for (const t of a.treatments) renders.push(await ports.render(t, a.audio));
    if (renders.some(r => !r || r.audio !== a.audio || typeof r.video !== 'string' || !r.video || !times(r.cutsMs) || r.cutsMs.length !== a.beatsMs.length)) return handoff('Rendered media failed deterministic QC.');
    const qc = renders.flatMap((r, i) => a.beatsMs.map((atMs, eventIndex) => {
      const cutMs = r.cutsMs[eventIndex]!;
      return { treatment: a.treatments[i]!.id, atMs, cutMs, offsetMs: cutMs - atMs };
    }));
    const flagged = qc.filter(e => Math.abs(e.offsetMs) > p.tolerance);
    const spans = flagged.map(e => ({ startMs: Math.max(0, Math.min(e.atMs, e.cutMs) - p.tolerance), endMs: Math.min(a.durationMs, Math.max(e.atMs, e.cutMs) + p.tolerance) }));
    const request = { node: 'perceive.av' as const, audio: a.audio, renders, spans, criteria, spendMeter: p.spendMeter };
    let review = await ports.perceive({ ...request, mode: 'subscription-frames' });
    if (spans.length) review = await ports.perceive({ ...request, mode: 'flagged-av' });
    // A frame-only answer cannot establish audio alignment, even if the edit manifest looks good.
    const identical = renders[0]!.video === renders[1]!.video && JSON.stringify(renders[0]!.cutsMs) === JSON.stringify(renders[1]!.cutsMs);
    if ((!review.audioSupported && !identical) || review.degraded) return handoff(review.degraded ?? 'Audio unsupported; watch and listen manually.');
    if (!Array.isArray(review.events) || review.events.length !== qc.length || qc.some(expected =>
      !review.events.some(e => e.treatment === expected.treatment && e.atMs === expected.atMs &&
        Number.isFinite(e.cutMs) && Number.isFinite(e.offsetMs) && e.cutMs === expected.cutMs && e.offsetMs === expected.offsetMs)))
      return handoff('Perception evidence is incomplete or disagrees with rendered timing.');
    const scores = a.treatments.map(t => review.events.filter(e => e.treatment === t.id).reduce((sum, e) => sum + Math.abs(e.offsetMs), 0) / a.beatsMs.length);
    const winner = Math.abs(scores[0]! - scores[1]!) <= p.tolerance ? null : a.treatments[scores[0]! < scores[1]! ? 0 : 1]!.id;
    return { status: 'judged' as const, winner, summary: winner ? `${winner} has better pacing.` : 'No difference.',
      criteria, evidence: review.events, stages: ['deterministic-qc', 'subscription-frames', ...(spans.length ? ['flagged-av'] : [])],
      provenance: a.treatments.map(t => ({ treatment: t.id, engine: t.engine, license: p.allowed[t.engine.trim().toLowerCase()] })), spendMeter: p.spendMeter };
  } catch { return handoff('Rendering or perception failed. Retry the adapter or request human review.'); }
}
