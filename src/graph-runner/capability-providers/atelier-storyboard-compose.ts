import { renderExportedStoryboard } from '../../video-pipeline/recipes/storyboard-export.js';
import type { Shotlist } from '../../kit/atelier-storyboard/shotlist.js';
import type { StoryboardEdl } from '../../video-pipeline/recipes/hyperframes.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../capabilities.js';

const contract = 'atelier.storyboard-compose@1' as const;

/** The graph and desktop export use the same EDL verification and render boundary. */
export function createStoryboardComposeRegistry(command?: StoryboardEdl['run']) {
  const registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
    id: contract, input: { type: 'object' }, output: { type: 'object' },
  });
  return registerGraphCapabilityProviderDeclaration(registry, {
    id: 'atelier-storyboard-compose', provides: [contract], tier: 'free',
    async invoke(context) {
      const input = (context.nodeInput ?? context.input) as { board?: Shotlist; folder?: string } | undefined;
      if (!input?.board || typeof input.folder !== 'string' || !input.folder) {
        return { ok: false, outcome: 'failed', error: 'Storyboard and export folder are required' };
      }
      const result = await renderExportedStoryboard(input.board, input.folder, command);
      return result.outcome === 'ok'
        ? { ok: true, outcome: 'done', result }
        : { ok: false, outcome: 'failed', error: result.reason, result };
    },
  });
}
