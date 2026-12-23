// Replay the historical fixture and the doctor contract against isolated ledger devices.
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { diagnoseBottleneck } from '../../../cli/op-elan-bottleneck-doctor.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { runDoctorKit } from '../../../kit/bottleneck-doctor/node.js';
import { observeReplay, reviewReplay, simWorldScenarios as doctorScenes } from '../supervisors/bottleneck-doctor-real-bottleneck.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOTTLENECK-DOCTOR-MASKED-BY-READY',
  title: 'Bottleneck doctor finds binding review and test-run stages',
  async run(ctx) {
    const at = Date.parse('2026-12-14T00:16:00Z');
    const root = join(ctx.universeRoot, 'replay');
    reviewReplay(root, at);
    const facts = await observeReplay(root, at);
    const config = loadDoctor();
    const rx = diagnoseBottleneck(facts, config).prescription;
    const actual = [facts.metrics.review_tick_gap_min, facts.metrics.review_waiting, facts.metrics.review_held_prs,
      facts.metrics.review_train_waiting, facts.metrics.lands_per_hour, facts.metrics.review_tick_health, rx?.stage, rx?.cause_key];
    const expected = [11, 1, 4, 43, 1, 1, 'review', 'review_tick_health'];
    ctx.recorder.event('replay', { actual, expected, tickGapMin: config.policy.review.tick_gap_min });
    if (JSON.stringify(actual) !== JSON.stringify(expected) || !(11 > config.policy.review.tick_gap_min)) {
      return { ok: false, reason: 'Stopped-loop replay differs', diff: JSON.stringify({ actual, expected }) };
    }
    // The existing supervisor scenes exercise the real rank/act/verify and council nodes,
    // including the test-run replay, binding ready, ineffective follow-ups and synthetic events.
    for (const scene of doctorScenes) {
      const outcome = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, scene.id) });
      ctx.recorder.event('contract-scene', { id: scene.id, outcome });
      if (!outcome.ok) return outcome;
    }
    // Exercise a real failed review probe, not a fabricated observation.
    const unreadableRoot = join(ctx.universeRoot, 'review-read-failure');
    mkdirSync(join(unreadableRoot, 'land-graph', 'train.jsonl'), { recursive: true });
    writeFileSync(join(unreadableRoot, 'land-graph', 'ledger.jsonl'), '');
    const failedReview = await observe(unreadableRoot, at, config, {
      idle: async () => ({ idleWithWork: [], stalledHolders: [] }), env: { NODE_ENV: 'test' },
    });
    const emptyInput = await runDoctorKit('rank', {}, join(ctx.universeRoot, 'empty-input'));
    const failures = { reviewProbe: failedReview.probes?.review_hold?.ok,
      held: failedReview.metrics.review_held_prs, waiting: failedReview.metrics.review_train_waiting,
      emptyOk: emptyInput.ok, emptyOutcome: emptyInput.outcome, emptyError: emptyInput.error };
    ctx.recorder.event('failure-paths', failures);
    if (failures.reviewProbe !== false || failures.held !== null || failures.waiting !== null ||
        failures.emptyOk !== false || failures.emptyOutcome !== 'fail' ||
        failures.emptyError !== 'Bottleneck Doctor rank requires observed facts') {
      return { ok: false, reason: 'Failure paths did not fail closed', diff: JSON.stringify(failures) };
    }
    return { ok: true };
  },
}];
