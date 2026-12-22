// Synthetic events at the growth-path frame entry. The link exists only when the policy row is one frame.
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { browserGrowthPathFrame, loadGrowthPathPolicy, type GrowthPathPolicy } from './browser-demo-figma-growth-path.js';

const POLICY = join(import.meta.dir, '../../../../graphs/policies/browser-demo-figma-growth-path.yaml');

function withStages(policy: GrowthPathPolicy, stages: GrowthPathPolicy['stages']): GrowthPathPolicy {
  return { ...policy, stages };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-BROWSER-DEMO-FIGMA-GROWTH-PATH',
    title: 'Browser growth path resolves to one Figma frame link',
    async run(ctx) {
      const policy = loadGrowthPathPolicy(POLICY);
      const frame = browserGrowthPathFrame(policy);
      ctx.recorder.event('browser.growth-path', { ok: frame.ok, frames: frame.ok ? 1 : 0 });
      if (!frame.ok) return simWorldFailure(frame.reason, frame.reason);
      const pinned = frame.frameUrl === `https://www.figma.com/design/${policy.fileKey}?node-id=${policy.nodeId}`
        && frame.stageIds.length >= policy.minStages
        && frame.cell === 'BROWSER-DEMO-FIGMA-GROWTH-PATH'
        && frame.row === 'browser';
      return pinned ? { ok: true } : simWorldFailure(frame.frameUrl, 'frame link drifted from policy');
    },
  },
  {
    id: 'BROWSER-GROWTH-PATH-EMPTY-ROW',
    title: 'An empty browser row refuses to publish a frame link',
    async run(ctx) {
      const frame = browserGrowthPathFrame(withStages(loadGrowthPathPolicy(POLICY), []));
      ctx.recorder.event('browser.growth-path.empty', { ok: frame.ok, reason: frame.ok ? 'published' : frame.reason });
      return !frame.ok && frame.reason === 'empty-row'
        ? { ok: true }
        : simWorldFailure(JSON.stringify(frame), 'empty row still published a link');
    },
  },
  {
    id: 'BROWSER-GROWTH-PATH-OVERSIZED-ROW',
    title: 'An oversized browser row refuses to publish one frame',
    async run(ctx) {
      const policy = loadGrowthPathPolicy(POLICY);
      const extra = Array.from({ length: policy.maxStages + 1 }, (_, i) => ({
        id: `extra-${i}`, label: `Extra ${i}`, when: 'Synthetic overflow stage.',
      }));
      const frame = browserGrowthPathFrame(withStages(policy, extra));
      ctx.recorder.event('browser.growth-path.oversized', { ok: frame.ok, reason: frame.ok ? 'published' : frame.reason });
      return !frame.ok && frame.reason === 'oversized-row'
        ? { ok: true }
        : simWorldFailure(JSON.stringify(frame), 'oversized row still published a link');
    },
  },
];
