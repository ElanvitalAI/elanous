import { getCatalog } from '../../registry/loader.js';
import { estimateTokens } from '../../tokens.js';

/** Solar Pro 4 uses OpenRouter's model id on the app side and the bare id on the wire. */
export function isSolarPro4Model(model: string | undefined): boolean {
  return /^(?:openrouter\/)?upstage\/solar-pro4$/i.test(model ?? '');
}

/** Reproduce the pre-optimization request from the same commit during an A/B run. */
export function solarOptimizationEnabled(): boolean {
  return process.env.ELANOUS_SOLAR_OPTIMIZE !== '0';
}

/** Only narrow an existing budget. The wire includes tool definitions and JSON schema. */
export function solarOutputBudget(wireModel: string, requested: number, messages: unknown, tools: unknown, responseFormat: unknown): number {
  const spec = getCatalog().models.get(`openrouter/${wireModel.toLowerCase()}`);
  const cap = Math.min(requested, spec?.outputMaxTokens ?? requested);
  if (!spec?.contextSize) return cap;
  const available = spec.contextSize - estimateTokens(JSON.stringify({ messages, tools, response_format: responseFormat }));
  // A heuristic alone cannot establish that the entire window is exhausted.
  return available > 0 ? Math.min(cap, available) : cap;
}

export const SOLAR_CHAT_VARIANT = `## Provider variant: solar

Match the user's language. Keep Korean names exact. Be concise and flag uncertainty.
Use native tools with declared JSON arguments. For JSON tasks output only schema-valid JSON.
`;
