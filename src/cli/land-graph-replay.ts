import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDocOnly, replayAttempt, type ReplayRow } from '../land-graph/land-graph.js';

/** One row per recorded coach-land attempt (.out file) of `date`, in file order. */
export function replayDay(dir: string, files: (pr: number) => string[]): ReplayRow[] {
  if (!existsSync(dir)) return [];
  const outs = readdirSync(dir).filter(n => /^coach-land-\d+[a-z]?\.out$/.test(n)).sort();
  const rows: ReplayRow[] = [];
  for (const n of outs) {
    const m = /^coach-land-(\d+)([a-z]?)\.out$/.exec(n)!; const pr = Number(m[1]);
    const out = readFileSync(join(dir, n), 'utf8');
    const log = join(dir, `coach-land-${pr}${m[2]}.log`);
    // A later attempt (b/c…) rewrites the bare .log — use it only for the newest attempt of the PR.
    const newest = !outs.some(o => o > n && o.startsWith(`coach-land-${pr}`) && /^coach-land-\d+[a-z]?\.out$/.test(o) && Number(/\d+/.exec(o)![0]) === pr);
    const text = out + (existsSync(log) && (m[2] || newest) ? `\n${readFileSync(log, 'utf8')}` : '');
    const line = /· rc=(\d+) · (MERGED|OPEN|CLOSED)/.exec(out);
    const rc = line ? Number(line[1]) : Number(/^RC=(\d+)/m.exec(out)?.[1] ?? 1);
    const state = line ? line[2]! : 'OPEN';
    // A coach pre-check STOP prints only «STOP …» (no ledger line).
    if (!line && !/STOP/.test(out)) continue;
    rows.push(replayAttempt(pr, n.replace(/\.out$/, ''), rc, state, text, isDocOnly(files(pr))));
  }
  return rows;
}

export function replayMarkdown(rows: ReplayRow[]): string {
  const lines = ['| PR | attempt | actual | graph | class | match |', '|---|---|---|---|---|---|'];
  for (const r of rows) lines.push(`| #${r.pr} | ${r.attempt} | ${r.actual} | ${r.graph} | ${r.cls ?? ''} | ${r.match ? '✓' : `✗ ${r.note ?? ''}`} |`);
  const m = rows.filter(r => r.match).length;
  lines.push('', `${m}/${rows.length} match · lands ${rows.filter(r => r.actual === 'MERGED').length} · STOPs ${rows.filter(r => r.actual !== 'MERGED').length}`);
  return lines.join('\n');
}
