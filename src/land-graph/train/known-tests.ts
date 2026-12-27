import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';

// Producers never take the fleet lock. LAND drains these atomic receipts on its normal tick.
export interface TestReport {
  reporter: string;
  at: string;
  tests: string[];
  incident?: string;
  landed?: number;
}

export const inbox = (root: string) => join(root, 'land-graph', 'test-reports');

/** A name the repair can run: a test file, or a file main itself cannot parse. A sentence is not one. */
export const testReportName = (name: string): boolean =>
  /(?:^|\s)\S+\.(?:test|spec)\.[cm]?[jt]sx?\b/u.test(name) || /\S+ does not parse on main: /u.test(name);

export function reportTests(root: string, reporter: string, at: Date, names: unknown, incident?: string, landed?: number) {
  const tests = Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string')
    .map(n => n.trim().replace(/\s+/gu, ' ').replace(/ \[[\d.]+m?s\]$/, '')).filter(testReportName) : [];
  if (!tests.length && !landed) return;
  try {
    writeJsonAtomic(join(inbox(root), randomUUID() + '.json'), { reporter, tests, at: at.toISOString(), incident, landed });
  } catch (error) { console.error('LAND test report unavailable', reporter, error); }
}

export function reportMission(root: string, id: string, at: Date, text: string) {
  const tests: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:[-*] )?(?:also fails on main|MAIN_FAIL)\s*:\s*(.+)$/i.exec(line)
      ?? /^\s*(?:[-*] )?(.+?)\s+also fails on main\.?\s*$/i.exec(line);
    if (m) tests.push(m[1]!.replace(/^`|`$/g, ''));
  }
  reportTests(root, 'mission:' + id, at, tests);
}
