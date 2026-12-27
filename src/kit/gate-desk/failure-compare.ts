/** The rows bun prints a second time at its end: «N tests failed:», its N failures without their files, its totals. A run inside a test
 *  prints such a list too, and a real failure can follow it. So a row is a repeat only when it says the same as a row already read, down to
 *  its measured time, in a whole list: exactly N rows, then totals up to «Ran N tests». Anything else is kept.
 *  For readers that have only the text. A gate that decides reads bun's junit file (compareFailures below). */
export function closingListRows(lines: readonly string[]): Set<number> {
  const out = new Set<number>(), seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const n = Number(/^(\d+) tests? failed:\s*$/u.exec(lines[i]!)?.[1] ?? 0);
    if (n) {
      const rows: number[] = [];
      let at = i + 1;
      for (; at < lines.length && (!lines[at]!.trim() || lines[at]!.startsWith('(fail)')); at++) if (lines[at]!.trim()) rows.push(at);
      while (at < lines.length && (!lines[at]!.trim() || /^\s*\d+ (?:pass|fail|skip|todo|filtered out|errors?|snapshots?|expect\(\) calls)\b/u.test(lines[at]!))) at++;
      const repeat = (row: number) => /\[\s*\d+(?:\.\d+)?\s*(?:ms|s|m)\s*\]\s*$/u.test(lines[row]!) && seen.has(lines[row]!.trimEnd());
      if (rows.length === n && /^Ran \d+ tests? across /u.test(lines[at] ?? '') && rows.every(repeat)) for (const r of rows) out.add(r);
    }
    if (lines[i]!.startsWith('(fail)')) seen.add(lines[i]!.trimEnd());
  }
  return out;
}

/** scripts/test-deterministic.ts prints this when a signal ended one of its processes: a run with this line did not measure all its files. */
export const SUITE_PROCESS_KILLED = '[test-deterministic] a test process was killed before its result';

/** One run of bun's tests: its output, the junit file it wrote (only at the end of its own run) and the test files it was given. */
export interface TestRun { log: string; junit?: string | null; files?: readonly string[] }

/** Are this PR's test failures main's, or its own? The one answer for every gate. */
export interface FailureCompare {
  /** every failure of the head run, as «file > test name» */
  all: string[];
  /** main fails the same test in the same file: never a reason to stop a PR */
  preexisting: string[];
  /** main ran and does not fail it */
  fresh: string[];
  /** a run that did not reach its end, or a failure without its test: neither a stop nor a pass — measure again */
  unknown: string[];
  /** ratchets: what this head adds to a list main already fails on (such a test is in `fresh`) */
  grown: Record<string, string[]>;
  /** ratchets in `preexisting` whose output is not main's, with no whole list to compare: told to the owner, never a stop */
  differs: string[];
}

/** `head` and `base` = the same tests on the merged tree and on the main it was merged with. Which test failed, and with what message, is
 *  read from the junit files: a run inside a test can print anything, but it does not write there. The text only adds the errors bun counts
 *  outside any test. `ratchet`: one test guards the whole tree, so its name alone would excuse a violation this head adds — when both
 *  sides print their whole list, its entries (never the line number) are compared too.
 *  Self-contained: the pregate sends its source to the gate host. */
export function compareFailures(head: TestRun, base?: TestRun | null, ratchet = false): FailureCompare {
  type Said = { items: string[] | null; text: string };
  type Read = { ended: boolean; rows: Map<string, Said>; unclear: string[]; paths: Set<string> };
  // without what differs between two checkouts of one tree: line numbers, the checkout's own path, times
  const plain = (s: string) => s.replace(/:\d+(?=\D|$)/gu, '').replace(/(?<![\w.-])\/[^\s"':]*?\/(?=(?:src|scripts|test|apps|graphs)\/)/gu, '')
    .replace(/,$/u, '').replace(/\b\d+(?:\.\d+)? ?m?s\b/gu, '#').trim();
  const decode = (s: string) => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(lt|gt|quot|apos|amp));/giu, (_, dec, hex, name) =>
    name ? ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' } as Record<string, string>)[name.toLowerCase()]! : String.fromCodePoint(dec ? Number(dec) : parseInt(hex, 16)));
  // Bun's diff prints an array of strings one entry a line. Anything else inside the brackets (objects, cut lines) is not a list we can read.
  const listOf = (said: string[]): string[] | null => {
    const rows = said.filter(l => /^\+\s/u.test(l) && !/^\+ Received\s/u.test(l)).map(l => plain(l.slice(1)));
    const items = rows[0] === '[' && rows.at(-1) === ']' ? rows.slice(1, -1) : rows;
    return items.length && items.every(l => /^"(?:[^"\\]|\\.)*"$/u.test(l)) ? items : null;
  };
  const read = (run: TestRun): Read => {
    const xml = run.junit ?? '', rows = new Map<string, Said>(), unclear: string[] = [];
    const ended = xml.trimEnd().endsWith('</testsuites>');
    const lines = run.log.replace(/\x1b\[[0-9;]*[A-Za-z]/gu, '').split(/\r?\n/u);
    const paths = new Set(lines.filter(l => !/^\s*(?:\d+ \||at )/u.test(l) && /(?:^|[\s"'(/])(?:src|scripts|test|apps|graphs|docs|\.rules)\/\S/u.test(l)).map(plain));
    if (!ended) return { ended, rows, unclear: ['the run did not reach its end'], paths };
    const names: string[] = [], times = new Map<string, number>(), ran = new Set<string>();
    let key = '', failed = false;
    for (const m of xml.matchAll(/<(\/?)(testsuite|testcase|failure|error)\b((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>/gu)) {
      const attr = (name: string) => decode(new RegExp(`\\s${name}="([^"]*)"`, 'u').exec(m[3]!)?.[1] ?? '');
      if (m[2] === 'testsuite') { if (m[1]) names.pop(); else if (!m[4]) names.push(attr('name')); }
      else if (m[2] === 'testcase') {
        if (m[1]) continue;
        const file = attr('file').replace(/^\.\//u, '');
        failed = false; key = '';
        if (attr('name') === '(unhandled error)' && !attr('line')) continue; // Bun 1.5 also gives an error outside any test a row; it is read from the text below, as with 1.4
        ran.add(file);
        key = file + ' > ' + [...names.slice(1), attr('name')].join(' > ').replace(/\s+/gu, ' ').trim(); // names[0] is the file
        const nth = (times.get(key) ?? 0) + 1;
        times.set(key, nth);
        if (nth > 1) key += ` (${nth})`; // a second test of the same name in one file is another test
      } else if (!m[1] && key && !failed) {
        failed = true;
        const said = (attr('message') || attr('type')).split('\n');
        rows.set(key, { items: listOf(said), text: said.map(plain).filter(Boolean).join('\n') });
      }
    }
    // A file that did not load, or a promise nobody awaited: bun counts it («1 error») but writes it only in the text.
    // Its own totals are the last block of the output.
    const end = lines.map(l => /^Ran \d+ tests? across /u.test(l)).lastIndexOf(true), given = Number(/across (\d+) files?\./u.exec(lines[end] ?? '')?.[1] ?? -1);
    let errors = 0;
    for (let at = end - 1; at >= 0 && (!lines[at]!.trim() || /^\s*\d+ [a-z]/u.test(lines[at]!)); at--) errors ||= Number(/^\s*(\d+) errors?$/u.exec(lines[at]!)?.[1] ?? 0);
    const loose = new Map<string, Said>();
    let file = '', seen = 0;
    for (const [at, line] of lines.entries()) {
      const heading = /^(?:\.\/)?(\S.*\.(?:test|spec)\.[cm]?[jt]sx?):\s*$/u.exec(line)?.[1];
      if (heading && (!run.files || run.files.includes(heading))) file = heading;
      if (line.trim() !== '# Unhandled error between tests') continue;
      seen++;
      const until = lines.indexOf('-------------------------------', at + 2);
      const said = lines.slice(at + 2, until < 0 ? at + 2 : until).filter(l => !/^\s*(?:\d+ \||at |\^)/u.test(l)).map(plain).filter(Boolean);
      const label = file + ' > unhandled error between tests: ' + (said[0] ?? '');
      let name = label, occurrence = 1;
      while (loose.has(name)) name = `${label} (${++occurrence})`;
      loose.set(name, { items: null, text: said.join('\n') });
    }
    // A run inside a test prints them too; then they cannot be told apart.
    if (errors && errors === seen && loose.size === seen && file) for (const [name, said] of loose) { rows.set(name, said); ran.add(name.split(' > ')[0]!); }
    else if (errors) unclear.push(`${errors} unhandled error(s) between tests, not told apart in the output`);
    // A runner that starts bun more than once joins the reports it finds: a part that was cut is only missing.
    const absent = (run.files ?? []).filter(f => !ran.has(f));
    if (given !== run.files?.length) for (const f of absent) unclear.push(f + ' > gave no result');
    return { ended, rows, unclear, paths };
  };
  const mine = read(head), main = base ? read(base) : null;
  const names = [...mine.rows.keys()].sort();
  // main says nothing about this file (or, for an error without its file, about any)
  const silent = (k: string) => !!main && main.unclear.some(u => !u.includes(' > ') || k.startsWith(u.split(' > ')[0] + ' > '));
  const unsure = names.filter(k => !main?.ended || k.startsWith(' > ') || (!main.rows.has(k) && silent(k)));
  const judged = names.filter(k => !unsure.includes(k));
  const grown: Record<string, string[]> = {}, differs: string[] = [];
  for (const k of ratchet ? judged.filter(k => main!.rows.has(k)) : []) {
    const now = mine.rows.get(k)!, then = main!.rows.get(k)!;
    if (now.items && then.items) {
      const rest = [...then.items];
      const added = now.items.filter(item => { const at = rest.indexOf(item); if (at >= 0) rest.splice(at, 1); return at < 0; });
      if (added.length) grown[k] = added;
    } else if (now.text !== then.text || [...mine.paths].some(p => !main!.paths.has(p))) differs.push(k); // it may print its list instead of comparing it
  }
  const old = (k: string) => main!.rows.has(k) && !grown[k];
  return { all: [...names, ...mine.unclear].sort(), preexisting: judged.filter(old), fresh: judged.filter(k => !old(k)), unknown: [...unsure, ...mine.unclear].sort(), grown, differs };
}
