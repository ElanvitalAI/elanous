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

export const NO_DETAIL = 'No failure detail: the evidence only names the instance. Report again with the error text or a log line.';
const instance = new Set<string>(parse(readFileSync(join(policiesDir(), 'failure-inbox.yaml'), 'utf8')).instance_fields ?? []);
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
