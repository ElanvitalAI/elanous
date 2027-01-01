import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';

// Producers never take the fleet lock. LAND drains these atomic receipts on its normal tick.
export interface TestReport {
  reporter: string;
  at: string;
  tests: string[];
  incident?: string;
  landed?: number;
  /** The server that saw the red ('' = not known). Absent = the reporter measured main itself. */
  host?: string;
  /** The commit of main the test was red on (40 characters). Absent = not known. */
  main?: string;
  /** What each test printed from its error on, where the reporter kept it. */
  said?: Record<string, string>;
  /** The tests were green there: the answer of the second server to a red that waited for it. */
  green?: boolean;
}

export const inbox = (root: string) => join(root, 'land-graph', 'test-reports');

/** A name the repair can run: a test file, or a file main itself cannot parse. A sentence is not one. */
export const testReportName = (name: string): boolean =>
  /(?:^|\s)\S+\.(?:test|spec)\.[cm]?[jt]sx?\b/u.test(name) || /\S+ does not parse on main: /u.test(name);

const nameOf = (n: string): string => n.trim().replace(/\s+/gu, ' ').replace(/ \[[\d.]+m?s\]$/, '');
const SAID_MAX = 1_500;   // not-policy: how much of one test's output a row keeps
/** The outputs of the named tests, without secrets. Anything else in the receipt is left out. */
const saidOf = (raw: unknown, tests: readonly string[]): Record<string, string> => Object.fromEntries(Object.entries(raw && typeof raw === 'object' ? raw : {})
  .flatMap(([name, text]) => typeof text === 'string' && text.trim() && tests.includes(nameOf(name)) ? [[nameOf(name), redactSecretText(text).slice(0, SAID_MAX)]] : []));

export function reportTests(root: string, reporter: string, at: Date, names: unknown, incident?: string, landed?: number, host?: string, main?: unknown, said?: unknown, green?: boolean) {
  const tests = Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string')
    .map(nameOf).filter(testReportName) : [];
  if (!tests.length && !landed) return;
  try {
    writeJsonAtomic(join(inbox(root), randomUUID() + '.json'), { reporter, tests, at: at.toISOString(), incident, landed, host,
      ...(typeof main === 'string' && /^[0-9a-f]{40}$/u.test(main) ? { main } : {}), ...(said ? { said: saidOf(said, tests) } : {}), ...(green ? { green } : {}) });
  } catch (error) { console.error('LAND test report unavailable', reporter, error); }
}

export function reportMission(root: string, id: string, at: Date, text: string, host = '') {
  const tests: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:[-*] )?(?:also fails on main|MAIN_FAIL)\s*:\s*(.+)$/i.exec(line)
      ?? /^\s*(?:[-*] )?(.+?)\s+also fails on main\.?\s*$/i.exec(line);
    // `file.test.ts` > `a case`: the marks around each part are not part of the name, and with them no reading of that file ever answers it (12-29: 18 waiting repairs).
    if (m) tests.push(m[1]!.replace(/^`|`$/g, '').replace(/^(\S+\.(?:test|spec)\.[cm]?[jt]sx?)`\s*>\s*`?/u, '$1 > '));
  }
  reportTests(root, 'mission:' + id, at, tests, undefined, undefined, host);
}
