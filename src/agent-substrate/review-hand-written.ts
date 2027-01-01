// REVIEW-READS-OWN-LINES (12-30): #62787 brought a PDF reader (minified code, fonts, a lock file) and was refused as «input too large» six times.
// Nobody writes such files and no reviewer can judge them line by line. The reviewer is told which they are and how big, and reads the rest.
import { reviewerContextDiffPath, splitDiffByFile } from './pr-review-prompt.js';

export interface UnwrittenFile { path: string; kind: 'binary' | 'font' | 'lock file' | 'minified'; bytes: number }

const LOCK_FILES = /(?:^|\/)(?:bun\.lockb?|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|uv\.lock|Gemfile\.lock|go\.sum)$/;
const FONTS = /\.(?:woff2?|ttf|otf|eot|pfb|bcmap)$/i;
const SHIPPED_CODE = /\.(?:js|mjs|cjs|css|map)$/i;
const LONG_LINE = 1_000; // not-policy: characters of a line no person types
const ENOUGH = 5_000; // not-policy: a smaller file is cheap to show, whatever its form

/** Why nobody wrote this file by hand, read from its own diff · null = a person's file, shown as it is. The name alone never says «minified»:
 *  its lines must be such lines, so a readable file cannot hide behind `.min.js`. */
function unwrittenKind(path: string, chunk: string): UnwrittenFile['kind'] | null {
  if (/^GIT binary patch$|^Binary files .* differ$/m.test(chunk)) return FONTS.test(path) ? 'font' : 'binary';
  if (LOCK_FILES.test(path)) return 'lock file';
  if (FONTS.test(path)) return 'font';
  if (!SHIPPED_CODE.test(path)) return null;
  const changed = chunk.split('\n').filter(line => /^[+-](?!\+\+ |-- )/.test(line));
  const all = changed.reduce((sum, line) => sum + line.length, 0), long = changed.reduce((sum, line) => sum + (line.length > LONG_LINE ? line.length : 0), 0);
  return all > ENOUGH && long > all / 2 ? 'minified' : null;
}

/** The diff without the files nobody writes. When nothing else is changed the diff stays as it is: a review of nothing is no review. */
export function handWrittenDiff(diff: string, sizes: (paths: string[]) => ReadonlyMap<string, number>): { diff: string; unwritten: UnwrittenFile[] } {
  const kept: string[] = [], out: UnwrittenFile[] = [];
  for (const chunk of splitDiffByFile(diff)) {
    const path = reviewerContextDiffPath(chunk, 'b'), kind = path ? unwrittenKind(path, chunk) : null;
    if (path && kind) out.push({ path, kind, bytes: Buffer.byteLength(chunk) }); else kept.push(chunk);
  }
  if (!out.length || !kept.some(chunk => chunk.startsWith('diff --git '))) return { diff, unwritten: [] };
  const measured = sizes(out.map(file => file.path));
  return { diff: kept.join(''), unwritten: out.map(file => ({ ...file, bytes: measured.get(file.path) ?? file.bytes })) };
}

const NAMED = 200; // not-policy: names in the note; the rest is counted

/** What the reviewer is told about them. */
export function unwrittenNote(files: readonly UnwrittenFile[]): string {
  if (!files.length) return '';
  const total = files.reduce((sum, file) => sum + file.bytes, 0);
  return [`Not shown, because nobody writes them by hand: ${files.length} file(s), ${total} bytes. They ARE part of this PR; only their content is left out. `
    + 'Do not call them missing. Do say so if the PR does not explain where one comes from or why it is needed.',
    ...files.slice(0, NAMED).map(file => `- ${file.path} (${file.kind}, ${file.bytes} bytes)`),
    ...(files.length > NAMED ? [`- and ${files.length - NAMED} more`] : [])].join('\n');
}
