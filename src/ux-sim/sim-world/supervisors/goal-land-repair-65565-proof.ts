import { parse } from 'yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as releaseProof } from './goal-shared-red-ce9729e315e1d5f47d1ef379-proof.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65565-PROOF',
  title: 'Release dry-run retains packed service and main fail notices',
  async run(ctx) {
    const result = await releaseProof[0]!.run(ctx);
    if (!result.ok) return result;
    const graph = parse(ctx.readProduct('graphs/release/release-loop.yaml')) as {
      nodes: Array<{ id: string; notify?: { on?: string[] } }>;
    };
    const notices = graph.nodes.filter((node) => node.notify?.on?.length === 1 && node.notify.on[0] === 'fail').map((node) => node.id);
    const expected = ['gate', 'pwa', 'prepare', 'pwa-formal-update', 'desktop-win-verdict'];
    if (JSON.stringify(notices) !== JSON.stringify(expected)) {
      return simWorldFailure(JSON.stringify(notices), JSON.stringify(expected));
    }
    ctx.recorder.event('release.fail-notices.verified', { nodes: notices });
    return { ok: true };
  },
}];
