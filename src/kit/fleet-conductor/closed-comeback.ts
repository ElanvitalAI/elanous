import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../ops-values/reader.js';

export function loadComebackPolicy(): { max: number; causes: Readonly<Record<string, readonly string[]>> } | null {
  try {
    const p = parse(readFileSync(join(policiesDir(), 'fleet-conductor.yaml'), 'utf8')).closed_comeback;
    if (!p || !Number.isInteger(p.max_per_tick) || p.max_per_tick < 1 || !p.causes || !['hold', 'split', 'reauthor', 'retry'].every(k => Array.isArray(p.causes[k]) && p.causes[k].every((x: unknown) => typeof x === 'string' && x.length))) return null;
    return { max: p.max_per_tick, causes: p.causes };
  } catch { return null; }
}

/** The cause when it is a real name · null for the words that say nobody found one. */
export const causeNamed = (cause: string | null | undefined): string | null => cause && !['unnamed', 'unclassified', 'no-cause'].includes(cause) ? cause : null;

export type ComebackWay = 'retry' | 'split' | 'reauthor' | 'hold';
export interface ComebackInput {
  readonly closedAt: string;
  readonly installedAt: string | null;
  readonly cause: string;
  readonly occurrences: number;
  readonly doctoredAt?: string;
  readonly lastComebackInstall?: string;
  readonly landed: boolean | null;
  readonly openPr: boolean | null;
  readonly causes: Readonly<Record<string, readonly string[]>>;
}
/** `ends` = a person's answer, money, a secret, an open or landed PR: nothing else may take the goal up again either. */
export interface ComebackDecision { readonly way: ComebackWay; readonly reason: string; readonly ends?: true }

/** Pure, fail-closed policy: unanswered external facts are never evidence of absence. */
export function closedComeback(i: ComebackInput): ComebackDecision {
  if (i.landed || i.openPr) return { way: 'hold', reason: i.landed ? 'landed' : 'open-pr', ends: true };
  const normalized = i.cause.toLowerCase(), names = (way: ComebackWay) => (i.causes[way] ?? []).some(word => word && normalized.includes(word.toLowerCase()));
  if (names('hold')) return { way: 'hold', reason: i.cause, ends: true };
  const install = i.installedAt ? Date.parse(i.installedAt) : NaN;
  const closed = Date.parse(i.closedAt);
  if (!Number.isFinite(install) || !Number.isFinite(closed)) return { way: 'hold', reason: 'install-unmeasured' };
  if (install <= closed) return { way: 'hold', reason: 'no-new-install' };
  if (i.lastComebackInstall === i.installedAt) return { way: 'hold', reason: 'already-this-install' };
  if (i.landed === null || i.openPr === null) return { way: 'hold', reason: 'delivery-unmeasured' };
  if (i.occurrences >= 2 && (!i.doctoredAt || Date.parse(i.doctoredAt) <= closed || !Number.isFinite(Date.parse(i.doctoredAt)))) return { way: 'hold', reason: 'doctor-needed' };
  for (const way of ['split', 'reauthor', 'retry'] as const) {
    if (names(way)) return { way, reason: i.cause || 'no-cause' };
  }
  return { way: 'hold', reason: `unknown:${i.cause || 'no-cause'}` };
}
