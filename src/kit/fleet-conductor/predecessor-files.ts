// PREDECESSOR-FILES (12-22: 67 of 86 queued 0.4.24 goals had security «unknown» because their text names no path). A cell that follows
// a landed PR («… (#49350) next») points at real files. A file is written as the goal's own target only when the cell's text or contract
// names that file too; the PR's other files are a reading hint below the steps, where the security judgement does not read.
// Observation: `predecessor-files` event. Recovery: no landed PR, no readable files or no name match = the goal stays «unknown».
import { basename } from 'node:path';
import { isNonExecutablePath } from '../../judge-butler/done-when.js';
import type { Candidate } from './index.js';

export interface PredecessorFiles { readonly pr: number; readonly named: readonly string[]; readonly others: readonly string[] }

export const product = (path: string): boolean => /^(?:src|scripts|graphs|apps|bin)\//.test(path) && !isNonExecutablePath(path)
  && !/^src\/ux-sim\/(?:worlds|sim-world)\//.test(path);

/** `text` names a file by its path, its file name, or a hyphenated stem. Cell ids are upper case, so an id never counts as a name. */
export function namesFile(text: string, path: string): boolean {
  const words = new Set((text.match(/[\w./-]+/g) ?? []).map(w => w.replace(/^[./]+|[./]+$/g, '')));
  const file = basename(path);
  const stem = file.replace(/\.[a-z0-9]+$/i, '');
  return words.has(path) || words.has(file) || (stem.includes('-') && words.has(stem));
}

export function predecessorFiles(c: Candidate, mergedFiles: (pr: number) => readonly string[] | null): PredecessorFiles[] {
  const core = c.contract?.core.map(row => row.claim) ?? [];
  const edges = c.contract?.edges.flatMap(row => [row.case, row.expect]) ?? [];
  const text = [c.title, c.done, ...core, ...edges].join('\n');
  const prs = new Set([...text.matchAll(/#(\d{4,6})\b/g)].map(m => Number(m[1])));
  return [...prs].flatMap(pr => {
    const files = (mergedFiles(pr) ?? []).filter(product);
    const named = files.filter(f => namesFile(text, f));
    return files.length ? [{ pr, named, others: files.filter(f => !named.includes(f)) }] : [];
  });
}

/** The brief line (own targets) and the hint after the steps (what the earlier PR touched). Either is '' when there is nothing to say. */
export function predecessorText(rows: readonly PredecessorFiles[]): { target: string; hint: string } {
  const target = rows.filter(r => r.named.length).map(r => `Files to change: ${r.named.join(', ')} (changed by #${r.pr} and named in this cell).`).join(' ');
  const hint = rows.filter(r => r.others.length).map(r =>
    `Earlier work #${r.pr} also changed: ${r.others.join(', ')}. This cell does not name them; start reading there, do not assume they are the target.`).join('\n');
  return { target, hint };
}
