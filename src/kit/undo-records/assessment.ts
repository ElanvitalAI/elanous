/** Pure assessment of already authenticated measurement records. This module does not authenticate,
 * read, or write records; the caller must obtain records from the measuring door. */
export type NumberPromise = { readonly op: 'lt' | 'lte' | 'gt' | 'gte' | 'eq'; readonly value: number };
export type Part = { readonly text: string; readonly number?: NumberPromise };
export type Row = { readonly cell: string; readonly id: string; readonly textHash: string; readonly scene: string; readonly parts: readonly Part[] };
export type Measurement = {
  readonly cell: string;
  readonly row: string;
  readonly part: string;
  readonly rowHash: string;
  readonly scene: string;
  /** Hashes include the scene itself and every imported scene file. */
  readonly sceneFiles: Readonly<Record<string, string>>;
  readonly productFiles: Readonly<Record<string, string>>;
  readonly commit: string;
  readonly patch: string;
  readonly firstRedLine: string;
  readonly greenSeeds: readonly number[];
  readonly without: 'red' | 'green';
  readonly number?: { readonly withFix: number; readonly withoutFix: number };
  readonly server: string;
  readonly time: string;
};
export type Current = { readonly sceneFiles: Readonly<Record<string, string>>; readonly productFiles: Readonly<Record<string, string>> };
export type Assessment = { readonly proven: true } | { readonly proven: false; readonly row: string; readonly part: string; readonly cause: string };

const hashesEqual = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) => {
  const keys = Object.keys(a);
  return keys.length > 0 && keys.length === Object.keys(b).length && keys.every(k => !!a[k] && a[k] === b[k]);
};
const holds = (p: NumberPromise, n: number): boolean => {
  if (!Number.isFinite(n) || !Number.isFinite(p.value)) return false;
  switch (p.op) {
    case 'lt': return n < p.value;
    case 'lte': return n <= p.value;
    case 'gt': return n > p.value;
    case 'gte': return n >= p.value;
    case 'eq': return n === p.value;
    default: return false;
  }
};

/** Check one row against current content hashes. Records MUST be authenticated by the caller;
 * proposal files or arbitrary JSON are not an acceptable source for `records`. */
export function assessRow(row: Row, current: Current | ((record: Measurement) => Current | null), records: readonly Measurement[]): Assessment {
  const fail = (part: string, cause: string): Assessment => ({ proven: false, row: row.id, part, cause });
  if (!row.parts.length) return fail('', 'no parts listed');
  if (!row.textHash || !row.scene) return fail('', 'row text or scene missing');
  const seen = new Set<string>();
  for (const part of row.parts) {
    if (!part.text.trim() || seen.has(part.text)) return fail(part.text, 'empty or duplicate part');
    seen.add(part.text);
    const candidates = records.filter(r => r.cell === row.cell && r.row === row.id && r.part === part.text);
    if (!candidates.length) return fail(part.text, 'no measurement');
    const problems: string[] = [];
    const valid = candidates.some(r => {
      let cause = '';
      const now = typeof current === 'function' ? current(r) : current;
      if (r.rowHash !== row.textHash) cause = 'row text changed';
      else if (!now) cause = 'current files unreadable';
      else if (now && (r.scene !== row.scene || !hashesEqual(r.sceneFiles, now.sceneFiles))) cause = 'scene changed';
      else if (now && !hashesEqual(r.productFiles, now.productFiles)) cause = 'product files changed';
      else if (!r.commit || !r.patch || !r.server || !r.time || !r.firstRedLine.trim()) cause = 'incomplete measurement';
      else if (r.without !== 'red') cause = 'scene did not turn red';
      else if (r.greenSeeds.length !== 5 || ![1, 2, 3, 4, 5].every(s => r.greenSeeds.includes(s))) cause = 'green seeds 1..5 missing';
      else if (part.number && (!r.number || !Number.isFinite(r.number.withFix) || !Number.isFinite(r.number.withoutFix) || !holds(part.number, r.number.withFix) || holds(part.number, r.number.withoutFix))) cause = 'number not measured or promise not broken';
      if (cause) problems.push(cause);
      return !cause;
    });
    if (!valid) return fail(part.text, problems[0] ?? 'invalid measurement');
  }
  return { proven: true };
}
