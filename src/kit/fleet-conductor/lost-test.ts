// What the tests of a pull request ask, and what a repair took of it. HQ asks before it pushes a repair, and the push check of the body asks the
// same while the body can still put the line back (pre-push-hook.ts loads this file by its path, so it imports nothing).
export const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$|^src\/ux-sim\//;
export const CHECK = /(?:\b(?:expect\w*|assert\w*)\b|(?<![.\w])(?:test|it)\b)(?:\.\w+)*\s*\(|\b(?:want|expected)\b\s*=/;
/** The path among `names` that differs from `path` only in upper and lower case · null = none. */
export function twinOf(names: readonly string[], path: string): string | null {
  const low = path.toLowerCase();
  return names.find(n => n !== path && n.toLowerCase() === low) ?? null;
}
/** The path a commit holds that differs from `path` only in case, looked for folder by folder without case: a folder spelled another
 *  way counts too (`sim-world/Land/x.ts` beside `sim-world/land/X.ts`). null = the commit holds no such path, or holds this very one. */
export function twinPath(names: (rev: string, dir: string) => readonly string[], rev: string, path: string): string | null {
  let at = '';
  for (const part of path.split('/')) {
    const want = (at ? `${at}/${part}` : part).toLowerCase(), hit = names(rev, at).find(n => n.toLowerCase() === want);
    if (!hit) return null;
    at = hit;
  }
  return at === path ? null : at;
}

const ASSERTS = /\b(?:expect\w*|assert\w*)\b(?:\.\w+)*\s*\(|\b(?:want|expected)\b\s*=/;
const STATEMENT_LINES_MAX = 400;   // not-policy: a call chain longer than this is not read as one statement
/** One line in two forms: `code` without its strings and its line comment, for counting brackets, and `kept` with its strings word for
 *  word and without the comment, for comparing · null = a quote that does not end on the line. */
function bare(line: string): { code: string; kept: { text: string; quoted: boolean }[] } | null {
  let code = '', quote = '', piece = '';
  const kept: { text: string; quoted: boolean }[] = [];
  const cut = (quoted: boolean) => { if (piece) kept.push({ text: piece, quoted }); piece = ''; };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      piece += ch;
      if (ch === '\\') { piece += line[i + 1] ?? ''; i++; } else if (ch === quote) { quote = ''; cut(true); }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { cut(false); quote = ch; piece = ch; continue; }
    if (ch === '/' && line[i + 1] === '/') break;
    code += ch; piece += ch;
  }
  if (quote) return null;
  cut(false);
  return { code, kept };
}
/** What a file asks, statement by statement: a line that opens a test is its own statement; an assertion runs from its line to the end of
 *  its call chain (brackets closed, and the lines after it that begin with a dot), blanks folded, so `expect(x)` + `.toBe(1)` on the next
 *  line is one statement and differs from `expect(x).toBeTruthy()`. null = the end of a statement could not be found surely. */
export function askedStatements(text: string | null): string[] | null {
  const rows = (text ?? '').split('\n'), out: string[] = [];
  // blanks are folded and dropped beside punctuation outside strings only: what stands inside a string is compared word for word
  const fold = (parts: readonly { text: string; quoted: boolean }[]) => {
    const merged: { text: string; quoted: boolean }[] = [];
    for (const p of parts) { const last = merged.at(-1); if (last && !last.quoted && !p.quoted) last.text += p.text; else merged.push({ ...p }); }
    return merged.map(p => p.quoted ? p.text : p.text.replace(/\s+/gu, ' ').replace(/\s*([()[\]{}.,;])\s*/gu, '$1')).join('').trim();
  };
  for (let i = 0; i < rows.length; i++) {
    const first = rows[i]!.trim();
    if (!CHECK.test(first)) continue;
    if (!ASSERTS.test(first)) { out.push(first); continue; }
    const parts: { text: string; quoted: boolean }[] = []; let depth = 0, j = i;
    for (;; j++) {
      if (j >= rows.length || j - i > STATEMENT_LINES_MAX) return null;
      const read = bare(rows[j]!);
      if (read === null) return null;
      parts.push(...read.kept, { text: ' ', quoted: false });
      for (const ch of read.code) depth += '([{'.includes(ch) ? 1 : ')]}'.includes(ch) ? -1 : 0;
      if (depth > 0) continue;
      // closed (or the line also closes what stood around it): the chain goes on only where the next written line begins with a dot
      let next = j + 1;
      while (next < rows.length && !rows[next]!.trim()) next++;
      if (depth === 0 && next < rows.length && /^\??\./u.test(rows[next]!.trim())) { j = next - 1; continue; }
      break;
    }
    out.push(fold(parts));
  }
  return out;
}
/** A red pull request also turns green when its tests ask for less. The first test that a repair took away or changed what it asks · null = none.
 *  What main itself took away since the branch left it does not count. `show` reads one file of one commit, null = it is not there.
 *  TWIN-ON-MAIN-IS-NOT-A-LOST-TEST (12-31: in 48 hours 41 finished repairs were refused as «test lost» at the fleet's push, and in 30 of them
 *  main held the same file under a name that differed only in case. The rule against such twins says «keep one», the repair took the pull
 *  request's copy out, and this check then called it lost: no body could satisfy both.) `names` lists the files of one folder of one commit.
 *  A file that is gone is not lost when main holds the same path in another case and the surviving head file asks at least everything the gone one
 *  asked, statement by statement and copy by copy (`askedStatements`: a weaker matcher on the next line of a chain is another
 *  statement). A twin that asks less is still a lost test, and what it lacks is named; a statement whose end cannot be found surely
 *  counts as «less». The comparison of a file that still exists (below) reads line by line as before. */
export function lostTest(show: (rev: string, path: string) => string | null, at: { from: string; head: string; main: string; base: string }, files: readonly string[],
  names?: (rev: string, dir: string) => readonly string[]): string | null {
  const lines = (text: string | null): string[] => (text ?? '').split('\n').map(x => x.trim()).filter(x => CHECK.test(x));
  for (const f of files.filter(x => TEST.test(x))) {
    const before = show(at.from, f);
    if (before === null) continue;   // the repair adds this test
    const after = show(at.head, f), main = show(at.main, f), base = show(at.base, f);
    const count = (text: string | null) => { const all = lines(text); return (x: string): number => all.filter(y => y === x).length; };
    const was = new Set(lines(before)), mine = count(before), now = count(after), inMain = count(main), inBase = count(base);
    // Main went on and the repair took main's file: only when the pull request asks for nothing of its own in it.
    if (after === main && base !== main && ![...was].some(x => mine(x) > inBase(x))) continue;
    if (after === null) {
      let twin: string | null = null;
      try { twin = names ? twinPath(names, at.main, f) : null; } catch { twin = null; }   // a folder that could not be listed has no twin
      if (!twin) return `a test that is gone: ${f}`;
      const surviving = show(at.head, twin);
      if (surviving === null) return `a test that is gone: ${f} (main has ${twin}, but head is missing it)`;
      const gone = askedStatements(before), there = askedStatements(surviving);
      if (!gone || !there) return `a test that is gone: ${f} (main has ${twin}, and what ${gone ? 'it asks' : 'the gone one asked'} could not be read surely)`;
      const times = (all: readonly string[], x: string): number => all.filter(y => y === x).length;
      const less = [...new Set(gone)].find(x => times(there, x) < times(gone, x));
      if (less !== undefined) return `a test that is gone: ${f} (main has ${twin}, and it does not ask: ${less.slice(0, 120)})`;
      continue;
    }
    // Copy by copy: main took three of six equal lines out of one test, and nine finished repairs were refused for it on 12-23.
    // A copy that both the pull request and main still have stays, whoever took the others.
    for (const x of was) {
      const theirs = Math.max(0, inBase(x) - inMain(x)), asks = Math.max(mine(x) - theirs, Math.min(mine(x), inMain(x)));
      if (now(x) < asks) return `what a test asks: ${f}: ${x.slice(0, 120)}`;
    }
  }
  return null;
}
