import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-LAND-TRAIN-44D10D',
  title: 'Land train loads independent risk and check policies',
  async run(ctx) {
    const source = loadLandTrainPolicyFile();
    const { imports, ...inline } = parse(source);
    if (!Array.isArray(imports) || imports.length !== 2 || 'risk' in inline || 'check' in inline) {
      return { ok: false, reason: 'expected two independent policy modules', diff: 'risk and check are still declared inline' };
    }

    const fixture = join(ctx.universeRoot, 'train-policy.yaml');
    writeFileSync(fixture, source);
    const actual = parseLandTrainPolicy(loadLandTrainPolicyFile(fixture));
    ctx.recorder.event('land-train.policy-loaded', { imports, shards: actual.check.shards, hubPaths: actual.risk.hubPaths });
    if (!actual.check.shards.includes('tsc') || !actual.risk.hubPaths.includes('bun.lock')) {
      return { ok: false, reason: 'imported risk or check policy missing', diff: JSON.stringify({ risk: actual.risk, check: actual.check }) };
    }

    // A pre-split override still takes the same path through validation and preserves explicit values.
    const legacy = {
      ...inline,
      check: { timeout_sec: 123, shards: ['tsc'] },
      risk: {
        base_green: 0.9, floor: 0.1, ceil: 0.99, per_100_changed_lines: 0.02, hub_touch: 0.1,
        per_prior_refusal: 0.03, per_path_refusal: 0.04, hub_paths: [], hub_suffixes: [],
      },
    };
    writeFileSync(fixture, stringify(legacy));
    const override = parseLandTrainPolicy(loadLandTrainPolicyFile(fixture));
    if (override.check.timeoutSec !== 123 || override.risk.baseGreen !== 0.9 ||
        !isDeepStrictEqual(override.check.shards, ['tsc'])) {
      return { ok: false, reason: 'legacy override changed', diff: JSON.stringify(override) };
    }
    return { ok: true };
  },
}];
