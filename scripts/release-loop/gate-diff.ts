import { parseFailureAttempts } from '../review-pregate-parser.js';

export { parseFailureAttempts };

export interface FailureDiff {
  newFailures: string[];
  fixed: string[];
  common: string[];
}

/** One failure identity may be printed more than once when a host retries or concatenates a test run. */
export function collapseGateFailureAttempts(ids: readonly string[]): { failures: string[]; observed: number; collapsed: number } {
  const failures = [...new Set(ids)].sort();
  return { failures, observed: ids.length, collapsed: ids.length - failures.length };
}

export class GateFailureAttributionMismatch extends Error {
  constructor(readonly label: string, readonly summary: number, readonly observed: number,
    readonly identified: number, readonly collapsed: number, readonly failures: readonly string[]) {
    super(`${label} incomplete (failure attribution mismatch: summary=${summary}, observed=${observed}, identified=${identified})`);
    this.name = 'GateFailureAttributionMismatch';
  }
}

/** Bun's file header followed by `(fail) name` lines is the identity source, or junit XML when provided. */
export function parseFailures(output: string, junit?: string): string[] {
  return [...new Set(parseFailureAttempts(output, undefined, junit))].sort();
}

/** GATE-INTRO-RECHECK (0.2.19) — the failures that are bun's «timed out» shape: a `(fail) name` line whose next line is
 *  `^ this test timed out after <n>ms.` (or TimeoutError in junit). An assertion failure prints its error above the `(fail)` line, never this. */
export function parseTimedOutFailures(output: string, junit?: string): string[] {
  return [...new Set(parseFailureAttempts(output, 'timeout', junit))].sort();
}

const xmlText = (value: string): string => value
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code))).replace(/&amp;/g, '&');

/** Failed test names from a bun junit report, in the same `<file> > <describe> > <name>` shape as {@link parseFailures}.
 *  Used when the console summary counts a failure but prints no `(fail)` line for it (09-30 0.2.6 gate: `--dots`). */
export function junitFailures(xml: string): string[] {
  const failures = new Set<string>();
  const suites: string[] = [];
  let file: string | undefined;
  let open: string | undefined;
  for (const match of xml.matchAll(/<(\/?)(testsuite|testcase|failure)\b([^>]*?)(\/?)>/g)) {
    const [, closing, tag, attrs, selfClosing] = match;
    const attr = (name: string) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs!); return m ? xmlText(m[1]!) : undefined; };
    if (tag === 'testsuite') {
      if (closing) { suites.pop(); continue; }
      suites.push(attr('name') ?? '');
      if (suites.length === 1) file = attr('file') ?? attr('name');
    } else if (tag === 'testcase') {
      if (closing) { open = undefined; continue; }
      const name = [...suites.slice(1), attr('name') ?? ''].join(' > ');
      open = selfClosing ? undefined : `${attr('file') ?? file} > ${name}`;
    } else if (tag === 'failure' && !closing && open) {
      failures.add(open);
    }
  }
  return [...failures].sort();
}

export function diffFailures(cut: Iterable<string>, baseline: Iterable<string>): FailureDiff {
  const c = new Set(cut);
  const b = new Set(baseline);
  return {
    newFailures: [...c].filter((id) => !b.has(id)).sort(),
    fixed: [...b].filter((id) => !c.has(id)).sort(),
    common: [...c].filter((id) => b.has(id)).sort(),
  };
}
