import type { Shard } from '../../worker/map-reduce.js';

/** Select the first, middle and last example from each share, in share order. */
export function commonMeasurePrompt(shards: readonly Shard[]): string {
  const samples = shards.map(({ payload }) => {
    const items = Array.isArray(payload) ? payload : [payload];
    return [...new Set([0, Math.floor((items.length - 1) / 2), items.length - 1])]
      .filter(i => i >= 0).map(i => items[i]);
  });
  return `Before the parts start, propose shared groups for these examples from every share. Return only JSON: {"groups":[{"name":"...","severity":"...","rule":"...","example":"..."}]}. Each field must be a nonempty string.\nExamples: ${JSON.stringify(samples)}`;
}

export function parseCommonMeasure(output: string): string {
  const value: unknown = JSON.parse(output);
  if (!value || typeof value !== 'object' || !('groups' in value) || !Array.isArray(value.groups) || !value.groups.length ||
      value.groups.some((g: unknown) => !g || typeof g !== 'object' || ['name', 'severity', 'rule', 'example'].some(k => typeof (g as Record<string, unknown>)[k] !== 'string' || !(g as Record<string, string>)[k]!.trim())) ||
      new Set(value.groups.map((g: { name: string }) => g.name)).size !== value.groups.length) throw new Error('Invalid common measure');
  return JSON.stringify(value.groups);
}
