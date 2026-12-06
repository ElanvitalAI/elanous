import type { LLMToolSpec } from '../llm/tool-spec.js';
import { creativeProjectId, getCreativeWidgetExecutor } from './widget-executor.js';

export const creativeWidgetTool: LLMToolSpec = {
  name: 'creative_widget_generate',
  description: 'Start a creative job with a declared provider and show its progress in chat. Use preview only when asked to simulate a job. A large spend waits for the user to confirm in chat.',
  parameters: {
    type: 'object',
    properties: {
      provider: { type: 'string', description: 'Provider key from the creative widget declaration' },
      prompt: { type: 'string' },
      model: { type: 'string' },
      params: { type: 'object', additionalProperties: true },
    },
    required: ['provider', 'prompt'],
    additionalProperties: false,
  },
};

export async function startCreativeWidget(args: Record<string, unknown>, sessionId?: string) {
  if (typeof args.provider !== 'string' || typeof args.prompt !== 'string' || !args.prompt.trim()) {
    return { output: 'A creative provider and prompt are required.' };
  }
  const { provider, ...input } = args;
  const widget = await getCreativeWidgetExecutor().begin(provider, input, creativeProjectId(sessionId));
  return { creativeWidgetId: widget.id, output: 'The creative job is available in chat.' };
}
