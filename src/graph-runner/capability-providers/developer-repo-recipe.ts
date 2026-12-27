import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../capabilities.js';
import { runDeveloperRepoRecipe } from '../../domains/developer-repo-recipe.js';
import { effectiveStateRoot } from '../../instance/resolve.js';

export function createDeveloperRepoRecipeRegistry(root = effectiveStateRoot()) {
  let registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
    id: 'developer.repo-recipe@1',
    input: {
      type: 'object',
      required: ['request'],
      properties: {
        request: { type: 'object' },
      },
    },
    output: { type: 'object' },
  });
  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'developer-repo-recipe',
    provides: ['developer.repo-recipe@1'],
    tier: 'free',
    async invoke({ nodeInput }) {
      try {
        const { request } = nodeInput as { request: unknown };
        const result = runDeveloperRepoRecipe(root, request);
        if (result.ok === false) {
          return {
            ok: false,
            outcome: 'failed',
            error: typeof result.error === 'string' ? result.error : 'Developer repo recipe failed',
            result,
          };
        }
        return { ok: true, outcome: 'done', result };
      } catch (error) {
        return {
          ok: false,
          outcome: 'failed',
          error: error instanceof Error ? error.message : 'Invalid developer repo recipe input',
        };
      }
    },
  });
  return registry;
}
