import { diagnoseBottleneck } from '../../../cli/op-elan-bottleneck-doctor.js';
import { loadDoctor, reviewHealth } from '../../../kit/bottleneck-doctor/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-LIVE-176200',
  title: 'Live policy and review observation feed the doctor diagnosis',
  async run({ recorder }) {
    const config = loadDoctor();
    const at = Date.now();
    const health = reviewHealth(null, null, config.policy.review.backoff_sec, config.policy);
    const missing = reviewHealth(null, null, null, config.policy);
    const result = diagnoseBottleneck({ at, throughputAt: null, overloadedHosts: [],
      metrics: { review_tick_health: health },
      risk: { at: new Date(at).toISOString(), schema: config.risk.schema, phase: 'test', sources: {} } }, config);
    const actual = { health, missing, metric: result.prescription?.metric };
    recorder.event('live-doctor-diagnosis', actual);
    return health === 1 && missing === null && result.prescription?.metric === 'review_tick_health'
      ? { ok: true } : { ok: false, reason: 'Live diagnosis or unmeasured input changed', diff: JSON.stringify(actual) };
  },
}];
