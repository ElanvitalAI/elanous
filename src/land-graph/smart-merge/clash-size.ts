// CLASH-EASY-FIRST. S: the short clock hands clashes to the check servers. C: it took them by the place of their cell on the board, so the hardest
// went first: 12-25, 76 answers in a day, none solved, while hands solved 109 clashes of which 91 had one or two blocks. Q: which clash first?
// A: the one with the fewest conflict blocks; the board only orders equals. The blocks are counted once for each head, at headquarters, with
// `git merge-tree`: no work folder, a few seconds in a turn. Observation: clash-sizes.json. Recovery: a head that cannot be counted stands in the middle.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GitRun } from '../../git-fs/smart-run.js';

const file = (root: string): string => join(root, 'land-graph', 'clash-sizes.json');
const READ_MS = 20_000; // not-policy: one merge-tree of this repository takes about a second
export type ClashSizes = Readonly<Record<string, number>>;
export function clashSizes(root: string): ClashSizes {
  try { return existsSync(file(root)) ? JSON.parse(readFileSync(file(root), 'utf8')) as ClashSizes : {}; } catch { return {}; } // torn or foreign: counted again
}

/** Conflict blocks between main and one head · null = git could not say. A file that clashes as a whole (deleted, binary) is one block. */
export function countBlocks(git: GitRun, main: string, head: string): number | null {
  const merged = git(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', main, head], { timeoutMs: READ_MS });
  if (merged.status === 0) return 0;
  const [tree, ...files] = merged.stdout.split('\0').filter(Boolean);
  if (merged.status !== 1 || !tree || !files.length) return null;
  const marks = git(['grep', '-c', '-z', '-e', '^<<<<<<< ', tree, '--', ...files.map(f => `:(literal)${f}`)], { timeoutMs: READ_MS });
  if (marks.status !== 0 && marks.status !== 1) return null;
  const counts = [...marks.stdout.matchAll(/\0(\d+)\n/gu)].map(m => Number(m[1]));
  return counts.reduce((a, b) => a + b, 0) + files.length - counts.length;
}

/** Counts the heads nobody counted yet, in the order given, until the time of this turn is used. Heads that left the list are forgotten. */
export function measureClashes(root: string, heads: readonly string[], count: (head: string) => number | null, budgetMs: number, clock: () => number = Date.now): ClashSizes {
  const known = clashSizes(root), sizes: Record<string, number> = {}, until = clock() + budgetMs;
  for (const head of heads) if (known[head] !== undefined) sizes[head] = known[head];
  let fresh = false;
  for (const head of heads) {
    if (sizes[head] !== undefined) continue;
    if (clock() >= until) break;
    const n = count(head);
    if (n !== null) { sizes[head] = n; fresh = true; }
  }
  if (fresh || Object.keys(known).length !== Object.keys(sizes).length) {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const tmp = `${file(root)}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(sizes) + '\n'); renameSync(tmp, file(root));
  }
  return sizes;
}

const MANY = 9, UNKNOWN = 4; // not-policy: sort ranks; more blocks than this are equally hard, and an uncounted head stands in the middle
export const sizeRank = (sizes: ClashSizes, head: string): number => Math.min(MANY, sizes[head] ?? UNKNOWN);
