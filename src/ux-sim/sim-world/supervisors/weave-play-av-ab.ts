import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import type { AvAsk, AvPorts } from '../../../graph-v2/play/av-compare.js';
import type { SimWorldScenario } from '../types.js';

export const fixtureAsk = (late = 250): AvAsk => ({
  rights: 'owned', audio: 'fixture:original-beat-track', durationMs: 2000, beatsMs: [500, 1000, 1500],
  treatments: [{ id: 'A', engine: 'manim', recipe: { delay: 0 } }, { id: 'B', engine: 'three.js', recipe: { delay: late } }],
});
/** Synthetic renderer/adapter boundary; no network, LLM rendering, credentials or paid calls. */
export function fixturePorts(trace: string[], degraded?: string): AvPorts {
  return {
    async render(t, audio) {
      trace.push(`render:${t.id}`);
      const delay = (t.recipe as { delay: number }).delay;
      return { audio, video: `fixture:render-${delay}`, cutsMs: [500, 1000, 1500].map(n => n + delay) };
    },
    async perceive(r) {
      trace.push(r.mode);
      if (r.mode === 'flagged-av' && (!r.spans.length || r.spendMeter !== 'WEAVE-PERCEIVE-AV-ADAPTER')) throw new Error('Unmetered or unflagged paid request');
      return { audioSupported: r.mode === 'flagged-av', degraded,
        events: r.renders.flatMap((render, i) => [500, 1000, 1500].map((atMs, j) => ({
          treatment: i === 0 ? 'A' : 'B', atMs, cutMs: render.cutsMs[j]!, offsetMs: render.cutsMs[j]! - atMs,
        }))) };
    },
  };
}
export async function callComparison(root: string, ask: unknown, ports?: AvPorts) {
  const response = await handleWeavePlay('POST', '/v1/graphs/fixture/play/compare-av',
    new Request('http://fixture.test/play', { method: 'POST', body: JSON.stringify(ask) }), { root, av: ports });
  return response.json();
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WEAVE-PLAY-AV-AB-PROOF', title: 'Same audio: aligned cuts beat half-beat late cuts, with timecoded evidence',
  async run(ctx) {
    const trace: string[] = [];
    const ab = await callComparison(ctx.universeRoot, fixtureAsk(), fixturePorts(trace));
    const aa = await callComparison(ctx.universeRoot, fixtureAsk(0), fixturePorts([]));
    const budget = await callComparison(ctx.universeRoot, fixtureAsk(), fixturePorts([], 'Budget downgrade'));
    const actual = { winner: ab.card.winner, offsets: ab.card.evidence.filter((e: { treatment: string }) => e.treatment === 'B').map((e: { offsetMs: number }) => e.offsetMs),
      trace, aa: aa.card.summary, budget: budget.card.status };
    const expected = { winner: 'A', offsets: [250, 250, 250], trace: ['render:A', 'render:B', 'subscription-frames', 'flagged-av'], aa: 'No difference.', budget: 'needs-human' };
    ctx.recorder.event('weave.play.av-comparison', { actual, expected });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'AV comparison mismatch', diff: JSON.stringify({ actual, expected }) };
  },
}];
