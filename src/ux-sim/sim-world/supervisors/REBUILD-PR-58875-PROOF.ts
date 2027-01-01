import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTerraReview } from '../../../cli/land-graph-cli.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const H = 'c'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-58875-PROOF',
  title: 'Exercise JUD review model routing and preserve its boundaries',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'rebuild-pr-58875-'));
    const terra = catalogRouteModelId('terra');
    const cases = [
      ['terra', { model: terra, respondedModel: terra }, true],
      ['claude-acp-alias', { model: 'acp:claude/opus', respondedModel: 'opus[1m]' }, true],
      ['glm', { model: 'openrouter/glm-x', respondedModel: 'glm-5' }, false],
      ['fallback', { requestedModel: terra, respondedModel: 'grok-5' }, true],
      ['stale-head', { respondedModel: 'grok-5', headCommit: 'd'.repeat(40) }, false],
      ['incomplete', { respondedModel: 'grok-5', reviewed: false }, false],
      ['missing-head', { respondedModel: 'grok-5', headCommit: undefined }, false],
    ] as const;
    try {
      for (const [index, [name, record, expected]] of cases.entries()) {
        const pr = index + 1;
        writeFileSync(join(dir, `pr-${pr}-${H.slice(0, 12)}.json`), JSON.stringify({
          verdict: 'pass',
          reviewed: true,
          headCommit: H,
          ...record,
        }));
        const actual = readTerraReview(dir, pr, H) !== null;
        ctx.recorder.event('land-graph.jud-relax', { name, accepted: actual });
        if (actual !== expected) return simWorldFailure(`${name}:${String(actual)}`, `${name}:${String(expected)}`);
      }
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
