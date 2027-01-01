// CORE-FINDINGS-OTHER-7 · 0.4.32 · P0 · HAND-24 · 2026-12-28
// Finding (DESKTOP-FEED-SIGNING-KEY-WIRING · review of #48963 at 5f0ce632060f · stays with 48051):
//   the matching-key scenario confirmed only pointer.json's independent signature verification and the staging
//   receipt — it never called the actual publish-side verification, so the required condition (a publishable feed)
//   was unproven. The case must pass the generated artifacts to the actual publish verification path and be
//   accepted.
// Case (U1): the pinned scenario runs with a spy recorder; the matching-key artifacts must be accepted by the
//   ACTUAL publish verification path — the shipped desktop-feed-publish step running the real child graph
//   (plan → route → upload → verify-cdn) with only the cloud edge bound to memory — recorded as
//   'windows-feed.publish-acceptance'. Expected vs observed.
// Pin (E1): every check DESKTOP-FEED-SIGNING-KEY-WIRING makes today is still made (the pinned run must pass).
import { simWorldFailure, type SimWorldRecorder, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as feedScenarios } from './DESKTOP-FEED-SIGNING-KEY-WIRING.js';

const pinned = feedScenarios.find(scenario => scenario.id === 'DESKTOP-FEED-SIGNING-KEY-WIRING')!;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-OTHER-7',
  title: 'The matching-key feed is passed to the actual publish verification path and accepted',
  async run(ctx) {
    // Product files pinned by this row: the actual publish verification path and the staging path the case goes
    // through (scene sources under src/ux-sim/ are never product-readable — see product-files.ts).
    ctx.readProduct('scripts/release-loop/desktop-feed-publish.ts');
    ctx.readProduct('scripts/release-loop/desktop-win-feed-stage.ts');
    const observed: Array<{ kind: string; data: Readonly<Record<string, unknown>> }> = [];
    const spy: SimWorldRecorder = { ...ctx.recorder, event: (kind, data = {}) => {
      observed.push({ kind, data: { ...data } });
      ctx.recorder.event(kind, data);
    } };
    const outcome = await pinned.run({ ...ctx, recorder: spy } as SimWorldScenarioContext);
    if (!outcome.ok) return outcome; // E1: the pinned scenario's checks are the ceiling — nothing loosened.
    const expected = [{ route: 'publish', nodes: ['plan', 'upload', 'verify-cdn'], feedStatus: 'done' }];
    const acceptance = observed
      .filter(row => row.kind === 'windows-feed.publish-acceptance')
      .map(row => ({ route: row.data.route, nodes: row.data.nodes, feedStatus: row.data.feedStatus }));
    if (JSON.stringify(acceptance) !== JSON.stringify(expected)) {
      return simWorldFailure(
        `expected the matching-key artifacts to be accepted by the actual publish verification path ${JSON.stringify(expected)}; observed ${JSON.stringify(acceptance)}`,
        'the matching-key scenario proved the pointer signature only by its own verify() and a hand-fed planner — the actual publish verification path (desktop-feed-publish graph) was never invoked',
      );
    }
    return { ok: true };
  },
}];
