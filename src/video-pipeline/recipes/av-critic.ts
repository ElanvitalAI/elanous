import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { Recipe } from './types.js';

export interface Shot {
  id: string; node: string; start: number; end: number; engine: string;
  rights: 'owned' | 'consenting'; syncSpans: Span[];
}
export interface Span { start: number; end: number }
export interface Finding {
  t_start: number; t_end: number; channel: 'picture' | 'sound' | 'sync' | 'text';
  issue: string; evidence: string; confidence: number;
  param_patch: Record<string, string | number>;
}
export interface Critique extends Omit<Finding, 'param_patch'> {
  schema: 'critique@1'; shot_id: string; severity: 'blocker'; provider: string;
  repair: { target_node: string; param_patch: Finding['param_patch'] };
}
export interface Perception {
  provider: string; findings: Finding[]; flagged: Span[];
  costUsd: number; complete: boolean; degraded?: string;
}
/** WEAVE-PERCEIVE-AV-ADAPTER seam. The adapter must reserve cost atomically in its
 * shared monthly meter BEFORE paid I/O, also honoring maxCostUsd; no direct API here.
 * Incomplete/degraded coverage is never a clean review. No renderer lives in this port. */
export interface CriticPorts {
  measure(shot: Shot): Promise<{ lufs: number; truePeak: number; evidence: string }>;
  perceive(request: { mode: 'subscription-frames' | 'paid-av'; shot: Shot; spans: Span[];
    monthlyBudgetKey: string; maxCostUsd: number }): Promise<Perception>;
  budget(key: string): Promise<number>;
  patch(shot: Shot, cards: Critique[]): Promise<void>;
  render(request: { shot: Shot; fromNodeId: string }): Promise<void>;
  // Durable memory/audit sink: cards, repair attempts, convergence and autopsy.
  record(event: string, data: Record<string, unknown>): Promise<void>;
}
export function criticPolicy() {
  const p = parse(readFileSync(new URL('../../../graphs/policies/motion-av-critic.yaml', import.meta.url), 'utf8'));
  for (const n of [...p.lufs, p.truePeakBelow, p.regenerations, p.regenerationCeiling])
    if (!Number.isFinite(n)) throw new Error('Invalid review policy');
  p.regenerations = Math.max(0, Math.min(Math.floor(p.regenerations), Math.floor(p.regenerationCeiling)));
  return p as { lufs: [number, number]; truePeakBelow: number; regenerations: number;
    filmBudgetKey: string; monthlyBudgetKey: string; allowedEngines: string[];
    deniedEngines: string[]; allowedLicense: string };
}
const validSpan = (s: Span, shot: Shot) => Number.isFinite(s.start) && Number.isFinite(s.end)
  && s.start >= shot.start && s.end <= shot.end && s.end > s.start;

/** Live recipe: decoded measurements → review → local patch → scene render → recheck. */
export const reviewVideo: Recipe = async ctx => {
  const shots = ctx.state.review_shots as Shot[];
  const ports = ctx.state.review_ports as CriticPorts;
  const history: Critique[] = [];
  const regenerations: Record<string, number> = Object.create(null);
  let costUsd = 0;
  const emit = async (event: string, data: Record<string, unknown>) => {
    ctx.log(event, data);
    await ports.record(event, data);
  };
  try {
    if (!ports || !Array.isArray(shots) || !shots.length) throw new Error('Review inputs or adapter unavailable');
    const p = criticPolicy();
    const seen = new Set<string>();
    for (const s of shots) {
      if (!s.id || !s.node || seen.has(s.id) || !Number.isFinite(s.start) || s.start < 0
          || !Number.isFinite(s.end) || s.end <= s.start || !Array.isArray(s.syncSpans)
          || !s.syncSpans.every(x => validSpan(x, s))) throw new Error('Invalid shot or timecode');
      seen.add(s.id);
      if (!['owned', 'consenting'].includes(s.rights)) throw new Error('Content consent required');
      const engine = s.engine.toLowerCase().replace(/\s+/g, '-');
      if (p.deniedEngines.includes(engine) || !p.allowedEngines.includes(engine))
        throw new Error('Engine license is not allowed');
    }
    const cap = await ports.budget(p.filmBudgetKey);
    if (!Number.isFinite(cap) || cap < 0) throw new Error('Film spend limit unavailable');
    for (const shot of shots) {
      regenerations[shot.id] = 0;
      for (;;) {
        const cards: Critique[] = [];
        const add = (f: Finding, provider: string) => {
          if (!validSpan({ start: f.t_start, end: f.t_end }, shot) || !f.evidence || !f.issue || !provider
              || !['picture', 'sound', 'sync', 'text'].includes(f.channel)
              || !Number.isFinite(f.confidence) || f.confidence < 0 || f.confidence > 1
              || !f.param_patch || !Object.keys(f.param_patch).length
              || Object.entries(f.param_patch).some(([k, v]) => ['__proto__', 'constructor', 'prototype'].includes(k)
                || !(typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)))))
            throw new Error('Invalid critique evidence or patch');
          const { param_patch, ...finding } = f;
          cards.push({ ...finding, schema: 'critique@1', shot_id: shot.id, severity: 'blocker', provider,
            repair: { target_node: shot.node, param_patch } });
        };
        const m = await ports.measure(shot);
        if (![m.lufs, m.truePeak].every(Number.isFinite) || !m.evidence) throw new Error('QC measurement unavailable');
        await emit('qc.measure', { shot: shot.id, ...m });
        const measured = (issue: string, param_patch: Finding['param_patch']) => add({
          t_start: shot.start, t_end: shot.end, channel: 'sound', issue, evidence: m.evidence,
          confidence: 1, param_patch,
        }, 'deterministic-qc');
        if (m.lufs < p.lufs[0] || m.lufs > p.lufs[1]) measured('Loudness out of range', { lufs: (p.lufs[0] + p.lufs[1]) / 2 });
        if (m.truePeak >= p.truePeakBelow) measured('True peak exceeds limit', { truePeakBelow: p.truePeakBelow });
        // Failed free checks go straight to repair: no subscription or paid call.
        if (!cards.length) {
          const perceive = async (mode: 'subscription-frames' | 'paid-av', spans: Span[]) => {
            if (!spans.every(s => validSpan(s, shot))) throw new Error('Invalid flagged span');
            if (mode === 'paid-av' && costUsd >= cap) throw new Error('Film spend cap reached; sound review incomplete');
            const r = await ports.perceive({ mode, shot, spans, monthlyBudgetKey: p.monthlyBudgetKey, maxCostUsd: cap - costUsd });
            if (!Number.isFinite(r.costUsd) || r.costUsd < 0 || r.costUsd > cap - costUsd
                || (mode === 'subscription-frames' && r.costUsd !== 0)) throw new Error('Invalid adapter spend receipt');
            costUsd += r.costUsd;
            await emit('perceive.av', { shot: shot.id, mode, spans, costUsd, degraded: r.degraded });
            if (!r.complete || r.degraded) throw new Error(r.degraded || 'Perception coverage incomplete');
            for (const f of r.findings) {
              if (!spans.some(s => f.t_start >= s.start && f.t_end <= s.end)) throw new Error('Finding outside reviewed span');
              add(f, r.provider);
            }
            return r;
          };
          const frames = await perceive('subscription-frames', [{ start: shot.start, end: shot.end }]);
          const spans = [...frames.flagged, ...shot.syncSpans];
          if (spans.length) await perceive('paid-av', spans);
        }
        history.push(...cards);
        await emit('review.av', { shot: shot.id, cards, costUsd, regeneration: regenerations[shot.id] });
        if (!cards.length) break;
        if (regenerations[shot.id]! >= p.regenerations) throw new Error(`Regeneration cap reached for ${shot.id}`);
        regenerations[shot.id]!++;
        await emit('patch.apply', { shot: shot.id, cards, regeneration: regenerations[shot.id] });
        await ports.patch(shot, cards);
        await ports.render({ shot, fromNodeId: shot.node });
      }
    }
    await emit('review.converged', { costUsd, regenerations, license: criticPolicy().allowedLicense });
    return { outcome: 'pass', produced: { critique: history, regenerations, costUsd }, note: 'All reviewed scenes passed' };
  } catch (e) {
    const reason = e instanceof Error ? e.message : 'Review failed';
    const autopsy = { reason, cards: history, regenerations, costUsd, handoff: 'needs-human' };
    ctx.log('autopsy.loop', autopsy);
    try { await ports?.record('autopsy.loop', autopsy); } catch { ctx.log('review.audit-unavailable', { reason }); }
    return { outcome: 'needs-human', produced: { critique: history, autopsy, regenerations, costUsd }, note: reason };
  }
};
