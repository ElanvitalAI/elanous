/** Text replacements only. No commands, guest paths, environment or machine state cross this boundary. */
export interface VmResultDiff {
  readonly id: string;
  readonly kind: 'file' | 'config';
  readonly target: string;
  readonly before: string;
  readonly after: string;
}

export function copyResultDiffs(value: unknown): VmResultDiff[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const ids = new Set<string>();
  const diffs: VmResultDiff[] = [];
  for (const d of value) {
    if (!d || typeof d.id !== 'string' || !d.id || ids.has(d.id)
      || (d.kind !== 'file' && d.kind !== 'config') || typeof d.target !== 'string' || !d.target
      || typeof d.before !== 'string' || typeof d.after !== 'string' || d.before === d.after) return undefined;
    ids.add(d.id);
    diffs.push({ id: d.id, kind: d.kind, target: d.target, before: d.before, after: d.after });
  }
  return diffs;
}
