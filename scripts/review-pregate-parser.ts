// The dispatch runner can ship this function as source to a checkout with no parser module.
/** Raw reporter rows, retaining repeated identities so gate attribution can distinguish retries from missing names. */
export function parseFailureAttempts(output: string, mode?: 'timeout', junit?: string): string[] {
  const failures: string[] = [];
  if (junit !== undefined) {
    if (!junit.trimEnd().endsWith('</testsuites>')) return failures;
    const decode = (s: string) => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(lt|gt|quot|apos|amp));/giu, (_, dec, hex, name) =>
      name ? ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' } as Record<string, string>)[name.toLowerCase()]! : String.fromCodePoint(dec ? Number(dec) : parseInt(hex, 16)));
    const suites: string[] = [], suiteFiles: (string | undefined)[] = [];
    let open: string | undefined, recorded = false;
    for (const m of junit.matchAll(/<(\/?)(testsuite|testcase|failure|error)\b((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>/gu)) {
      const attr = (name: string) => { const r = new RegExp(`\\s${name}="([^"]*)"`, 'u').exec(m[3]!); return r ? decode(r[1]!) : undefined; };
      if (m[2] === 'testsuite') {
        if (m[1]) { suites.pop(); suiteFiles.pop(); }
        else if (!m[4]) { suites.push(attr('name') ?? ''); suiteFiles.push((attr('file') ?? suiteFiles.at(-1))?.replace(/^\.\//u, '')); }
      } else if (m[2] === 'testcase') {
        if (m[1]) { open = undefined; recorded = false; continue; }
        const file = (attr('file') ?? suiteFiles.at(-1) ?? '').replace(/^\.\//u, '');
        const testName = [...suites.slice(1), attr('name') ?? ''].join(' > ').replace(/\s+/gu, ' ').trim();
        open = m[4] || !file || !testName ? undefined : `${file} > ${testName}`;
        recorded = false;
      } else if (!m[1] && open && !recorded) {
        if (mode === 'timeout') {
          const type = attr('type') ?? '', msg = attr('message') ?? '';
          if (!/\bTimeoutError\b/i.test(type) && !/\btimed out\b|\btimeout (?:exceeded|expired|reached)\b/i.test(msg)) continue;
        }
        recorded = true;
        failures.push(open);
      }
    }
    return failures;
  }
  let file: string | undefined;
  const lines = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split(/\r?\n/);
  // This function is shipped as source to remote runners: keep the recap detection self-contained.
  const again = new Set<number>(), seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const n = Number(/^(\d+) tests? failed:\s*$/u.exec(lines[i]!)?.[1] ?? 0);
    if (n) {
      const rows: number[] = [];
      let at = i + 1;
      for (; at < lines.length && (!lines[at]!.trim() || lines[at]!.startsWith('(fail)')); at++) if (lines[at]!.trim()) rows.push(at);
      while (at < lines.length && (!lines[at]!.trim() || /^\s*\d+ (?:pass|fail|skip|todo|filtered out|errors?|snapshots?|expect\(\) calls)\b/u.test(lines[at]!))) at++;
      const repeat = (row: number) => /\[\s*\d+(?:\.\d+)?\s*(?:ms|s|m)\s*\]\s*$/u.test(lines[row]!) && seen.has(lines[row]!.trimEnd());
      if (rows.length === n && /^Ran \d+ tests? across /u.test(lines[at] ?? '') && rows.every(repeat)) for (const row of rows) again.add(row);
    }
    if (lines[i]!.startsWith('(fail)')) seen.add(lines[i]!.trimEnd());
  }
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
