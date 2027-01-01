/**
 * RECOVERY-NEEDS-DETAIL (0.4.24 · DIRECTOR 12-22): a repair needs something to investigate.
 *
 * S: a failure record opens a repair cell, and the fleet sends the cell to a body.
 * C: 12-22 169 of 214 open recovery goals said only which tab or batch had stopped (`{"state":"failed","host":null,"cell":null}`): no
 *    error, no log. 22 agy missions in a day answered «the failure is not in the task», whichever brain ran them.
 * A: a record whose evidence only names the instance opens no cell and is not launched. The reporter owes the error text; the next
 *    report that carries it opens the repair.
 * 세 얼굴: 관측 = the row's `decision` ⊕ the `no-detail` hold · 판단 근거 = failure-inbox.yaml#instance_fields · 수복과 인계 = the reporter.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../ops-values/reader.js';
import { DEFAULT_EXPIRIES } from '../resource-facts/defaults.js';

export const NO_DETAIL = 'No failure detail: the evidence only names the instance. Report again with the error text or a log line.';
const policy = parse(readFileSync(join(policiesDir(), 'failure-inbox.yaml'), 'utf8')) as { instance_fields?: string[]; wait_lines?: string[]; leaving_tests?: { why: string; files: string[] } };
const instance = new Set<string>(policy.instance_fields ?? []), waits = policy.wait_lines ?? [];
const leaving = policy.leaving_tests, leavingEnds = Date.parse(DEFAULT_EXPIRIES['failure-inbox-leaving-tests'] ?? '');
const blank = (v: unknown): boolean => v === null || v === '' || (Array.isArray(v) && !v.length);

/** False only when the evidence is a record that says which one (host, time, state) and nothing about what went wrong. */
export function hasFailureDetail(row: { readonly evidence?: string }): boolean {
  let facts: unknown;
  try { facts = JSON.parse(row.evidence ?? ''); } catch { return true; } // plain text, or none: the line itself is the message
  if (!facts || typeof facts !== 'object' || Array.isArray(facts)) return true;
  return Object.entries(facts).some(([key, value]) => !instance.has(key) && !blank(value));
}

/** How a goal names a failure it repairs besides its own: the message and where it was seen. */
export const coverLine = (row: { readonly line: string; readonly ref?: string }): string => row.ref && !row.line.includes(row.ref) ? `${row.line} (${row.ref})` : row.line;

/** The whole line says that something waits (failure-inbox.yaml#wait_lines; one that ends with «*» is the beginning of the line). Such a record is never the cause of a structural cell. */
export const isWait = (row: { readonly line: string }): boolean => {
  const line = row.line.replace(/\s+/gu, ' ').trim();
  return waits.some(w => w.endsWith('*') ? line.startsWith(w.slice(0, -1)) : line === w);
};

/** Why a record opens no repair although it says what it saw: something waits (12-31: 27 open cells asked that a full server be never full again), or the test is
 *  about a part that leaves the product soon (failure-inbox.yaml#leaving_tests, until its day). null = a repair may open. The record itself stays.
 *  A line about a pull request is not judged here: «merge-conflict» waits for the train and is work for the repair of that pull request, and one that is red on a
 *  leaving test would stand for ever without its repair. */
export function opensNoRepair(row: { readonly line: string; readonly ref?: string; readonly kind?: string }, now: number): string | null {
  if (row.kind === 'pr') return null;
  if (isWait(row)) return `It only says that something waits: ${row.line.slice(0, 120)}. Whoever makes it wait has the reason.`; // not-policy: length of a sentence
  const seen = `${row.ref ?? ''} ${row.line}`, file = leaving && now < leavingEnds ? leaving.files.find(f => new RegExp(`(?<![\\w/.-])(?:\\./)?${f.replace(/[.*+?^$()[\]{}|\\]/gu, '\\$&')}(?![\\w-])`, 'u').test(seen)) : undefined;
  return file ? `${file}: ${leaving!.why}` : null;
}
