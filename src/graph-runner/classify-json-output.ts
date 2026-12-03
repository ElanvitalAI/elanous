import { graphContractValueMatches } from './capabilities.js';

/** The classify contract describes the model object; verdict selects a declared class. */
export async function classifyJsonOutput(prompt: string, schema: Readonly<Record<string, unknown>>,
  classes: readonly string[], callLLM: (prompt: string) => Promise<string>): Promise<Record<string, unknown>> {
  const instruction = `Reply with one JSON object matching this schema: ${JSON.stringify(schema)}. Its verdict must be one of: ${classes.join(', ')}.`;
  const base = prompt.replace('Reply with the bare class string, no quotes, no commentary.', instruction)
    .replace('If none clearly fits, reply with the single word: unknown', '');
  let reason = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await callLLM(attempt === 0 ? base : `${base}\n\nYour previous reply was not usable: ${reason}. ${instruction}`);
    let value: unknown;
    try { value = JSON.parse(response); } catch { reason = 'reply is not valid JSON'; continue; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) { reason = 'reply must be a JSON object'; continue; }
    const object = value as Record<string, unknown>;
    if (!graphContractValueMatches(schema, value)) {
      const missing = Array.isArray(schema.required) ? schema.required.filter((key): key is string => typeof key === 'string' && !Object.hasOwn(object, key)) : [];
      const properties = schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties) ? schema.properties as Record<string, Record<string, unknown>> : {};
      const invalid = Object.entries(properties).filter(([key, child]) => Object.hasOwn(object, key) && !graphContractValueMatches(child, object[key])).map(([key]) => key);
      reason = `JSON object violates output schema${missing.length ? `: missing required fields ${missing.join(', ')}` : ''}${invalid.length ? `: invalid fields ${invalid.join(', ')}` : ''}; expected ${JSON.stringify(schema)}`;
      continue;
    }
    if (typeof object.verdict !== 'string' || !classes.includes(object.verdict)) {
      reason = `field verdict must be one of ${classes.join('|')}`; continue;
    }
    return object;
  }
  throw new Error(`output schema not met after 2 attempts: ${reason}`);
}
