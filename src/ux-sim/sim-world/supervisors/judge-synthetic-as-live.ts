// SIM-WORLD supervisors — JUDGE-SYNTHETIC-AS-LIVE (대표 11-30 05:5x «합성 이벤트까지 쳐서 green 으로 인정 · 진짜 live 가 필요한
// 것은 많지 않아야»). Each scene drives the REAL judge-butler wake (wakeButler → runTick → judgeCell → trySign → the kit's
// assessSimEvidence ⊕ assessCriterionForSign). Only the LLM (one must, met) and the checklist write are faked. Five seeds, both
// engines. Expectations are independent literals (rule 11).
//   JB-SYNTH-AS-LIVE    a no-PR cell whose criterion is a live measurement («운영 실측 3회») with its own E4 test-universe run → signed
//                       on that run · the same criterion without the run, and a non-live criterion with a run → not signed
//   JB-E4-OWN-NO-PR     an «-E4» cell that cites no PR and carries its own E4 run → signed through the wake (the row set used to be
//                       empty → «doneCriterion 근거 없음» every tick)
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { fail, row, same, wake, yellow } from './judge-binding.js';
import { withCriterion } from './judge-sim-receipt.js';

const e4 = (layer: string, id: string, seed: number) =>
  `E4 ${layer} 층 — runId ev-synth-s${seed} · event: checklist.evidence.run · 2026-11-30T06:20:00Z · host synth-host · 칸 ${id} · 명령: bun test src/x/y.test.ts · rc 0`;

async function scene(ctx: SimWorldScenarioContext, tag: string, body: (seed: number, engine: SimWorldEngine) => Promise<SimWorldScenarioOutcome | null>): Promise<SimWorldScenarioOutcome> {
  for (const seed of [0, 1, 2, 3, 4].map(i => ctx.seed + i)) { const out = await body(seed, ctx.engine); if (out) return out; }
  ctx.recorder.event('synthetic-as-live:scene', { scenario: ctx.scenarioId, engine: ctx.engine, seeds: 5, tag });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JB-SYNTH-AS-LIVE',
    title: 'judge-butler: a no-PR cell whose done criterion is a live measurement signs on its own synthetic E4 run (test universe) — without the run, or with a non-live criterion, it does not',
    async run(ctx) {
      return scene(ctx, 'as-live', async (seed, engine) => {
        const { stem } = row(seed);
        const [live, bare, code] = [`${stem}-LIVE`, `${stem}-LIVE-NORUN`, `${stem}-CODE`];
        const layer = seed % 2 ? 'test' : 'ops-synthetic';
        const out = await wake(ctx, `as-live-${engine}-s${seed}`, engine, [
          withCriterion(yellow(live, e4(layer, live, seed)), '운영 실측 3회 연속 무사고'),
          withCriterion(yellow(bare, 'claimed by TC'), '운영 실측 3회 연속 무사고'),
          withCriterion(yellow(code, e4('test', code, seed)), 'deliver the table in docs'),
        ], []);
        if (!same(out.signed, [live])) return fail('signed', `seed ${seed} ${engine}: signed ${JSON.stringify(out.signed)} refused ${JSON.stringify(out.refused)} why ${JSON.stringify(out.why)}`);
        if (!out.evidence[live]!.includes(`E4 ev-synth-s${seed} rc 0 (own synthetic evidence run · no PR · live-equivalent «운영 실측»)`)) return fail('sign-line', `seed ${seed} ${engine}: ${out.evidence[live]}`);
        ctx.recorder.event('synthetic-as-live:signed', { seed, engine, layer });
        return null;
      });
    },
  },
  {
    id: 'JB-E4-OWN-NO-PR',
    title: 'judge-butler: an «-E4» cell citing no PR with its own E4 run is signed through the wake (its own run is its evidence row)',
    async run(ctx) {
      return scene(ctx, 'e4-own', async (seed, engine) => {
        const { stem } = row(seed); const id = `${stem}-E4`;
        const out = await wake(ctx, `e4-own-${engine}-s${seed}`, engine, [withCriterion(yellow(id, e4('sim', id, seed)), 'E4 evidence run rc 0')], []);
        if (!same(out.signed, [id])) return fail('signed', `seed ${seed} ${engine}: signed ${JSON.stringify(out.signed)} refused ${JSON.stringify(out.refused)}`);
        if (!out.evidence[id]!.includes(`E4 ev-synth-s${seed} rc 0 (own evidence run · no PR)`)) return fail('sign-line', `seed ${seed} ${engine}: ${out.evidence[id]}`);
        ctx.recorder.event('synthetic-as-live:e4-own', { seed, engine });
        return null;
      });
    },
  },
];
