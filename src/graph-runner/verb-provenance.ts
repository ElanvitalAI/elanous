// A launch preference or runtime cannot establish which provider answered after fallback.
// Keep the original unit evidence alongside this projection in both receipt formats.
export function verbProvenance(kind: 'hand-tab' | 'child-harness' | 'subagent', id: string | undefined, evidence: unknown) {
  const record = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  const brain = record(evidence) ? evidence.brain : undefined;
  const { provider, model } = record(brain) ? brain : {};
  return {
    body: id ? { kind, id } : null,
    actualBrain: typeof provider === 'string' && provider.trim() && typeof model === 'string' && model.trim()
      ? { provider: provider.trim(), model: model.trim() } : null,
  };
}
