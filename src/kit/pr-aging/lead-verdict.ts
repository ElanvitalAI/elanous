// One native read-only mission per batch. Only the local triage graph can act on a verdict.
export type Park = { pr: number; head: string; cause: string };
export type Verdict = { pr: number; head: string; action: 'rebase-merge' | 'repair' | 're-implement' | 'close'; reason: string };

export function verdicts(text: string, batch: Park[]): Verdict[] | null {
  try {
    const rows: Verdict[] = JSON.parse(text);
    if (!Array.isArray(rows) || rows.length !== batch.length) return null;
    const expected = new Map(batch.map(p => [p.pr, p.head]));
    for (const r of rows) {
      if (!expected.has(r.pr) || expected.get(r.pr) !== r.head ||
          !['rebase-merge', 'repair', 're-implement', 'close'].includes(r.action) ||
          typeof r.reason !== 'string' || !r.reason.trim()) return null;
      expected.delete(r.pr);
    }
    return rows.map(({ pr, head, action, reason }) => ({ pr, head, action, reason }));
  } catch { return null; }
}
