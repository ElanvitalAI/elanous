import { closingListRows } from '../src/kit/gate-desk/failure-compare.js';

// The dispatch runner can ship this function as source (with closingListRows) to a checkout with no parser module.
/** Raw reporter rows, retaining repeated identities so gate attribution can distinguish retries from missing names. */
export function parseFailureAttempts(output: string, mode?: 'timeout'): string[] {
  const failures: string[] = [];
  let file: string | undefined;
  const lines = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split(/\r?\n/), again = closingListRows(lines);
  for (const [index, raw] of lines.entries()) {
    // Bun prints path spaces verbatim. Reporter rows and indented diagnostics are not headers.
    const header = /^(?!\s|\((?:pass|fail|skip|todo)\)[ \t])(?:\.\/)?([^:\r\n]+\.(?:test|spec)\.[cm]?[jt]sx?):[ \t]*$/.exec(raw);
    if (header) { file = header[1]; continue; }
    // Line-start only: a title/body `(fail)` is not a reporter row. Trailing CR is still a real Bun fail row.
    const failed = /^\(fail\)[ \t]+(.+?)(?:[ \t]+\[[\d.]+(?:ms|s)\])?[ \t]*\r?$/.exec(raw);
    if (!failed || !file || again.has(index)) continue;
    if (mode === 'timeout' && !/^\^ this test timed out after \d+(?:\.\d+)?ms\.?$/.test(lines[index + 1]?.trim() ?? '')) continue;
    failures.push(`${file} > ${failed[1]!.trim()}`);
  }
  return failures;
}
