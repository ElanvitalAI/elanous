/** Changed executable lines are the intersection of added lines and LCOV's instrumented lines.
 * A changed source file absent from coverage is unknown, not zero. */
export function changedLinesTested(diff: string, reports: string[]): { covered: number; total: number; percent: number } | null {
  const changed = new Map<string, Set<number>>();
  let path: string | null = null, line = 0;
  for (const row of diff.split('\n')) {
    if (row.startsWith('+++ ')) {
      const name = row.slice(4);
      path = /\.[cm]?[jt]sx?$/.test(name) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(name) ? name : null;
      if (path && !changed.has(path)) changed.set(path, new Set());
    } else if (row.startsWith('@@ ')) {
      const match = /\+(\d+)(?:,\d+)? @@/.exec(row);
      if (!match) return null;
      line = Number(match[1]);
    } else if (path && row.startsWith('+') && !row.startsWith('+++ ')) changed.get(path)!.add(line++);
    else if (path && (row.startsWith(' ') || row.startsWith('-'))) { if (row[0] === ' ') line++; }
  }
  if (!changed.size || !reports.length) return null;
  const coverage = new Map<string, Map<number, number>>();
  for (const report of reports) {
    let file: string | null = null, ended = true;
    for (const row of report.split('\n')) {
      if (row.startsWith('SF:')) {
        if (!ended) return null;
        file = row.slice(3).replace(/^\.\//, ''); ended = false;
        if (!coverage.has(file)) coverage.set(file, new Map());
      } else if (row.startsWith('DA:')) {
        const match = /^DA:(\d+),(\d+)(?:,.*)?$/.exec(row);
        if (!file || !match) return null;
        const lines = coverage.get(file)!; const n = Number(match[1]);
        lines.set(n, (lines.get(n) ?? 0) + Number(match[2]));
      } else if (row === 'end_of_record') { if (!file) return null; file = null; ended = true; }
    }
    if (!ended) return null;
  }
  let covered = 0, total = 0;
  for (const [name, lines] of changed) {
    if (!lines.size) continue;
    const measured = coverage.get(name);
    if (!measured) return null;
    for (const n of lines) if (measured.has(n)) { total++; if (measured.get(n)! > 0) covered++; }
  }
  return total ? { covered, total, percent: Math.round(10000 * covered / total) / 100 } : null;
}
