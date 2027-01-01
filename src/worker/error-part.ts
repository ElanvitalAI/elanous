// The part of a long log that says what went wrong: read by the text of a repair, for a red of its own pull request and for a red test of main.
export const TAIL_LINES = 40;   // not-policy: how much of a log stands above one error
const NOISE = /^\s*(?:\[heavy-slot\]|TSC_SLOT\b|\[tsc-gate\](?!.*(?:FAIL|error TS|⚠|unmeasured)))/u;
export const TEST_FILE = /^(\S+\.test\.tsx?):$/u, TEST_END = /^\((pass|fail|skip|todo)\) (.+?)(?: \[[\d.]+m?s\])?\s*$/u;
/** Of a test log: what stands above each failing test that `news` names (absent = every failing test), with its file. Of any other: its end, without the
 *  lines about waiting for a place and the progress of the type check. */
export function errorPart(text: string, news?: ReadonlySet<string>): string {
  const lines = text.trimEnd().split('\n').filter(l => !NOISE.test(l)), out: string[] = [];
  const told = new Set<string>();   // the runner names every failure once more at the end of its log
  let from = 0, file = '', named = '';
  for (const [i, line] of lines.entries()) {
    const f = TEST_FILE.exec(line), end = TEST_END.exec(line);
    if (f) { file = f[1]!; from = i + 1; }
    if (!end) continue;
    if (end[1] === 'fail' && (!news || news.has(end[2]!)) && !told.has(end[2]!)) { told.add(end[2]!); if (file && file !== named) out.push(`${named = file}:`); out.push(...lines.slice(Math.max(from, i - TAIL_LINES), i + 1)); }
    from = i + 1;
  }
  return (out.length ? out : lines.slice(-TAIL_LINES)).join('\n');
}
