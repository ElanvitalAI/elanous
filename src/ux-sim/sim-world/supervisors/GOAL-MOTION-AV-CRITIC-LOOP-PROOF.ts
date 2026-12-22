import { ALL_RECIPES } from '../../../video-pipeline/walk-line.js';
import type { CriticPorts, Finding, Shot } from '../../../video-pipeline/recipes/av-critic.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Synthetic decoded-export facts. No media, network, process or nonconsenting content. */
export async function criticFixture(options: { clean?: boolean; noRepair?: boolean; engine?: string;
  rights?: string; monthlyRemaining?: number; failRender?: boolean; badMeasurement?: boolean; filmCap?: number; offsetCard?: boolean; flag?: boolean } = {}) {
  const shots: Shot[] = ['audio', 'brand', 'caption', 'sync', 'clean'].map((id, i) => ({
    id, node: `scene.${id}`, start: i * 5, end: i === 4 ? 30 : (i + 1) * 5,
    engine: options.engine ?? 'manim', rights: (options.rights ?? 'owned') as Shot['rights'],
    syncSpans: id === 'sync' ? [{ start: 16, end: 18 }] : [],
  }));
  const source = Object.fromEntries(shots.map(s => [s.id, {
    lufs: !options.clean && s.id === 'audio' ? -9 : -14.5,
    peak: !options.clean && s.id === 'audio' ? -1 : -2,
    token: !options.clean && s.id === 'brand' ? 'off-brand' : 'brand.primary',
    captionWidth: !options.clean && s.id === 'caption' ? 420 : 300,
    offset: !options.clean && s.id === 'sync' ? 0.4 : 0,
  }]));
  const rendered = structuredClone(source);
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const calls: string[] = [], renders: string[] = [];
  let remaining = options.monthlyRemaining ?? 500;
  const ports: CriticPorts = {
    budget: async () => options.filmCap ?? 5,
    record: async (event, data) => { events.push({ event, data }); },
    measure: async s => {
      calls.push(`measure:${s.id}`);
      return { lufs: options.badMeasurement ? NaN : rendered[s.id]!.lufs,
        truePeak: rendered[s.id]!.peak, evidence: `decoded:${s.id}` };
    },
    perceive: async r => {
      calls.push(`${r.mode}:${r.shot.id}`);
      const s = r.shot, f = rendered[s.id]!, findings: Finding[] = [];
      const issue = (channel: Finding['channel'], name: string, param_patch: Finding['param_patch']) => findings.push({
        t_start: options.offsetCard ? -1 : r.spans[0]!.start, t_end: r.spans[0]!.end, channel, issue: name,
        evidence: `decoded:${s.id}:${r.mode}`, confidence: 1, param_patch,
      });
      if (r.mode === 'subscription-frames') {
        if (f.token !== 'brand.primary') issue('picture', 'Off-brand color token', { token: 'brand.primary' });
        if (f.captionWidth > 360) issue('text', 'Caption overflows phone width', { captionWidth: 300 });
      } else {
        // Fake adapter exercises shared-meter refusal BEFORE any paid observation.
        if (remaining < 0.25 || r.maxCostUsd < 0.25) return { provider: 'fixture', findings: [], flagged: [],
          complete: false, degraded: 'Monthly budget downgrade; sound review incomplete', costUsd: 0 };
        remaining -= 0.25;
        if (Math.abs(f.offset) > 0.1) issue('sync', 'A/V offset', { offset: 0 });
      }
      return { provider: 'fixture', findings, flagged: options.flag && s.id === 'brand' ? [{ start: 6, end: 7 }] : [], complete: true, costUsd: r.mode === 'paid-av' ? 0.25 : 0 };
    },
    patch: async (s, cards) => {
      calls.push(`patch:${s.id}`);
      if (options.noRepair) return;
      for (const c of cards) {
        const patch = c.repair.param_patch;
        for (const [k, v] of Object.entries(patch)) {
          if (k === 'truePeakBelow') source[s.id]!.peak = Number(v) - 1;
          else Object.assign(source[s.id]!, { [k]: v });
        }
      }
    },
    render: async ({ shot, fromNodeId }) => {
      if (options.failRender) throw new Error('Scene render failed');
      renders.push(fromNodeId);
      rendered[shot.id] = structuredClone(source[shot.id]!);
    },
  };
  const result = await ALL_RECIPES['review.video']!({ workdir: '.',
    state: { review_shots: shots, review_ports: ports }, log: () => {} });
  return { result, events, calls, renders, source, rendered, remaining };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MOTION-AV-CRITIC-LOOP-PROOF', title: 'Five defects converge through the live Motion review recipe',
  async run() {
    const dirty = await criticFixture(), clean = await criticFixture({ clean: true });
    const stuck = await criticFixture({ noRepair: true });
    if (dirty.result.outcome !== 'pass' || (dirty.result.produced?.critique as unknown[]).length !== 5
        || clean.result.outcome !== 'pass' || (clean.result.produced?.critique as unknown[]).length !== 0
        || stuck.result.outcome !== 'needs-human' || stuck.renders.length !== 2)
      return simWorldFailure('Detection, zero false positives, or regeneration cap failed');
    return { ok: true };
  },
}];
