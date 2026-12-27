import type { GitRun } from '../../git-fs/smart-run.js';

interface Hunk {
  minus: string[];
  plus: { line: string; tokens: string[] }[];
}

const tokens = (s: string): string[] => s.match(/[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]/gu) ?? [];

function parseHunks(patch: string): Map<string, Hunk[]> {
  const files = new Map<string, Hunk[]>();
  let file = '';
  let hunk: Hunk | null = null;
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line === '+++ /dev/null' ? '' : line.slice(4).replace(/^b\//, '');
      if (file && !files.has(file)) files.set(file, []);
      hunk = null;
    } else if (file && line.startsWith('@@')) {
      hunk = { minus: [], plus: [] };
      files.get(file)!.push(hunk);
    } else if (file && hunk && line.startsWith('-')) {
      hunk.minus.push(...tokens(line.slice(1)));
    } else if (file && hunk && line.startsWith('+') && line.slice(1).trim()) {
      const text = line.slice(1);
      hunk.plus.push({ line: text, tokens: tokens(text) });
    }
  }
  return files;
}

/** Return the tokens each `+` line added beyond the hunk's `-` lines (LCS), so independent edits on one line can combine. */
function addedTokensPerLine(hunk: Hunk): { line: string; wanted: string[] }[] {
  if (!hunk.minus.length) return hunk.plus.map((p) => ({ line: p.line, wanted: p.tokens }));
  const plusTokens: string[] = [];
  const lineOf: number[] = [];
  for (let k = 0; k < hunk.plus.length; k++) {
    for (const tok of hunk.plus[k]!.tokens) {
      plusTokens.push(tok);
      lineOf.push(k);
    }
  }
  const minus = hunk.minus;
  let p = 0;
  while (p < minus.length && p < plusTokens.length && minus[p] === plusTokens[p]) p++;
  let s = 0;
  while (s < minus.length - p && s < plusTokens.length - p && minus[minus.length - 1 - s] === plusTokens[plusTokens.length - 1 - s]) s++;
  const matched = new Uint8Array(plusTokens.length);
  for (let i = 0; i < p; i++) matched[i] = 1;
  for (let i = 0; i < s; i++) matched[plusTokens.length - 1 - i] = 1;
  const m = minus.slice(p, minus.length - s);
  const n = plusTokens.slice(p, plusTokens.length - s);
  if (m.length && n.length && m.length * n.length <= 1_000_000) {
    const cols = n.length + 1;
    const dp = new Int32Array((m.length + 1) * cols);
    for (let i = m.length - 1; i >= 0; i--) {
      for (let j = n.length - 1; j >= 0; j--) {
        dp[i * cols + j] = m[i] === n[j]
          ? 1 + dp[(i + 1) * cols + j + 1]!
          : Math.max(dp[(i + 1) * cols + j]!, dp[i * cols + j + 1]!);
      }
    }
    let i = 0, j = 0;
    while (i < m.length && j < n.length) {
      if (m[i] === n[j]) { matched[p + j] = 1; i++; j++; }
      else if (dp[(i + 1) * cols + j]! >= dp[i * cols + j + 1]!) i++;
      else j++;
    }
  }
  const byLine = hunk.plus.map((entry) => ({ line: entry.line, wanted: [] as string[] }));
  for (let idx = 0; idx < plusTokens.length; idx++) {
    if (!matched[idx]) byLine[lineOf[idx]!]!.wanted.push(plusTokens[idx]!);
  }
  return byLine;
}

const CARRIED = 0.6; // not-policy: how much of the line the carrying line must hold, as in clash-faults NEAR
/** how many words of `x` stand in `y`, in order */
function shared(x: readonly string[], y: readonly string[]): number {
  let prev = new Array<number>(y.length + 1).fill(0);
  for (const t of x) { const row = [0]; for (let j = 1; j <= y.length; j++) row[j] = t === y[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, row[j - 1]!); prev = row; }
  return prev[y.length]!;
}
function carries(output: readonly (readonly string[])[], whole: readonly string[], wanted: readonly string[]): boolean {
  return output.some((have) => {
    let i = 0;
    for (const token of have) if (token === wanted[i]) i++;
    return i === wanted.length && shared(whole, have) >= CARRIED * whole.length;
  });
}
/** The lines a patch of ONE file adds of which every added word stands, in order, on one line of the text that is a version of it · a line that only takes words away is never among them. */
export function carriedAdditions(patch: string, text: string): Set<string> {
  const output = text.split('\n').map(tokens), out = new Set<string>();
  for (const hunks of parseHunks(patch).values()) for (const hunk of hunks) for (const { line, wanted } of addedTokensPerLine(hunk)) {
    if (wanted.length && carries(output, tokens(line), wanted)) out.add(line.trim());
  }
  return out;
}

/** Compare additions only in files changed by both sides (skipping regenerated/restored files); fail closed on unreadable Git data. */
export function revertSuspect(git: GitRun, base: string, pr: string, main: string, result: string, skip: readonly string[] = []): string[] {
  const diff = (tip: string) => git(['diff', '-U0', '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', base, tip]);
  const a = diff(pr); const b = diff(main);
  if (a.status !== 0 || b.status !== 0) return ['Unable to read side changes'];
  const skipped = new Set(skip);
  return lostAdditions(a.stdout, b.stdout, file => {
    const content = git(['show', `${result}:${file}`]);
    return content.status === 0 ? content.stdout : null;
  }, skipped);
}

/** The rule itself, on two patches over one base: an addition of either side that no single line of the result still carries. */
export function lostAdditions(ownPatch: string, theirPatch: string, contentOf: (file: string) => string | null, skipped: ReadonlySet<string> = new Set()): string[] {
  const own = parseHunks(ownPatch); const theirs = parseHunks(theirPatch); const lost: string[] = [];
  for (const [file, hunks] of own) {
    if (skipped.has(file) || !theirs.has(file)) continue;
    const content = contentOf(file);
    if (content === null) { lost.push(`${file}: result unreadable or deleted`); continue; }
    const output = content.split('\n').map(tokens);
    for (const hunk of [...hunks, ...theirs.get(file)!]) {
      for (const { line, wanted } of addedTokensPerLine(hunk)) {
        if (wanted.length && !carries(output, tokens(line), wanted)) lost.push(`${file}: ${line.trim()}`);
      }
    }
  }
  return lost;
}
