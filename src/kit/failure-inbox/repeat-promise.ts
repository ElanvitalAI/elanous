import { plainTest } from './test-name.js';

/** The small, immutable view used to turn a repeated inbox observation into a measurable promise. */
export interface RepeatFailureRecord {
  readonly id: string;
  readonly kind?: string;
  readonly ref?: string;
  readonly line: string;
  readonly evidence?: string;
  readonly count: number;
  readonly submitted: number;
  readonly lastSeen?: number;
  readonly command?: unknown;
  readonly answer?: unknown;
  readonly goodAnswer?: unknown;
  readonly actual?: unknown;
  readonly value?: unknown;
  readonly number?: unknown;
  readonly target?: unknown;
}

export interface RepeatPromise {
  readonly promise: string;
  readonly body: string;
}

const firstLine = (line: string): string => line.split(/[\r\n]/u, 1)[0]!.trim();
const asObject = (value: unknown): Record<string, unknown> | undefined => {
  if (typeof value !== 'string') return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch { return undefined; }
};
const text = (...values: unknown[]): string | undefined => values.find(value => typeof value === 'string' && value.trim()) as string | undefined;
const number = (...values: unknown[]): number | undefined => {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const found = /^\s*(-?\d+(?:\.\d+)?)\s*%?\s*$/u.exec(value);
      if (found) return Number(found[1]);
    }
  }
  return undefined;
};
const shown = (value: number): string => Number.isInteger(value) ? String(value) : String(value);
const date = (at: number): string => new Date(at).toISOString();

/**
 * Make the promise and the receipt body for a repeated failure.  `null` is deliberate:
 * a wait or a state-only observation has no fault that a cell can promise to repair.
 * This function has no filesystem, clock, board, or runner dependency.
 */
export function repeatPromise(row: RepeatFailureRecord): RepeatPromise | null {
  const line = firstLine(row.line);
  const stateOnly = line === 'Host environment suspected' || line === 'Main status stale' ||
    /^Body\s+[^:]+:\s+stalled$/u.test(line) ||
    /host-unfit/i.test(line) && /\bwait/i.test(line);
  if (!line || stateOnly) return null;

  const evidence = asObject(row.evidence);
  const command = text(row.command, evidence?.command, evidence?.cmd);
  const answer = text(row.answer, row.goodAnswer, evidence?.answer, evidence?.goodAnswer, evidence?.expected, evidence?.good, evidence?.output);

  let subject: string | undefined;
  if (row.kind === 'test' || /\S+\.test\.[cm]?[jt]sx?\s*(?::\d+)?\s*>\s*/u.test(row.ref ?? '')) {
    const test = plainTest(row.ref ?? line);
    if (/\S+\.test\.[cm]?[jt]sx?\s*>\s*/u.test(test)) subject = test;
  }

  if (subject) {
    return finish(row, `This recorded failure does not come back: ${subject}`);
  }
  if (command && answer) {
    return finish(row, `The command «${command}» answers «${answer}» when this failure is gone again.`);
  }

  const numbersInLine = /(-?\d+(?:\.\d+)?)\s+below\s+target\s+(-?\d+(?:\.\d+)?)/iu.exec(line);
  const actual = number(row.actual, row.value, row.number, evidence?.actual, evidence?.value, evidence?.number, numbersInLine?.[1]);
  const target = number(row.target, evidence?.target, numbersInLine?.[2]);
  if (actual !== undefined && target !== undefined && actual < target && command) {
    return finish(row, `The recorded number ${shown(actual)} reaches its target ${shown(target)}; command «${command}» reads it.`);
  }

  // Never slice this line: a diagnostic is often the only usable cause, and cutting it
  // in the old promoter made the cell promise something different from the record.
  return finish(row, `This recorded failure does not come back: ${line}`);
}

function finish(row: RepeatFailureRecord, promise: string): RepeatPromise {
  const last = row.lastSeen ?? row.submitted;
  return {
    promise,
    body: [
      `Seen: ${firstLine(row.line)}`,
      `Seen ${row.count} time${row.count === 1 ? '' : 's'}; first ${date(row.submitted)}; last ${date(last)}.`,
      `Record: eln fail show ${row.id}`,
    ].join('\n'),
  };
}
