import { authorGraph } from '../../../graph-v2/author/author.js';
import { canvasGraph } from '../graph/canvas-chat-author.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-FORMATION-FROM-PURPOSE',
  title: 'The author asks its brain for a light formation',
  async run(ctx) {
    const prompts: string[] = [];
    const deps = { callLLM: async (prompt: string) => { prompts.push(prompt); return `\`\`\`yaml\n${canvasGraph}\n\`\`\``; } };
    await authorGraph({ request: 'Summarize a document' }, deps);
    ctx.recorder.event('author.prompt', { hasFormationGuidance: prompts[0]?.includes('Choose the lightest formation') });
    if (!prompts[0]?.includes('Choose the lightest formation') || !prompts[0]?.includes('Never use a fleet when one Elan can do the work.'))
      return { ok: false, reason: 'formation guidance missing', diff: 'formation guidance missing' };
    prompts.length = 0;
    await authorGraph({ request: 'Keep my edited formation', currentYaml: canvasGraph }, deps);
    if (prompts[0]?.includes('Choose the lightest formation'))
      return { ok: false, reason: 'formation guidance overrides edits', diff: 'formation guidance overrides edits' };
    return { ok: true };
  },
}];
