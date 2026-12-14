// Feature supply counts implementation goals only; legacy rows without a kind default to implement.
// A repair id is never a feature, even if an old row omits (or misstates) its kind.
export function countFeatureQueue(goals: Readonly<Record<string, { status?: string; kind?: string }>>, statuses: readonly string[]): number {
  return Object.entries(goals).filter(([id, g]) => statuses.includes(g.status ?? '')
    && !id.startsWith('LAND-REPAIR-') && (g.kind == null || g.kind === '' || g.kind === 'implement')).length;
}
