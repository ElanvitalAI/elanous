// FLEET-FAILURE-CAUSES — every failed fleet outcome says why, what to do, and who does it.
//
// S/C/Q/A: graphs/policies/fleet-failure-causes.yaml.
// 세 얼굴: 관측 = `cause` on the outcome row and the event failure-named / 판단 근거 = the policy row that fits / 수복과 인계 = the row's owner; a
// failure no row fits goes to `unnamed.owner` by mail and to the failure inbox in the same tick.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../ops-values/reader.js';
import type { GoalOutcome } from './execution-yield.js';

/** The six ways on after a failure (seat-independent names, shared with the goal graph's triage). */
export const WAYS = ['again', 'prerequisite', 'split', 'partial', 'criteria', 'done'] as const;
export type Way = typeof WAYS[number];
export interface CauseRow { readonly way?: Way; readonly cause: string; readonly classes: readonly string[]; readonly match: readonly RegExp[]; readonly owner: string; readonly action: string }
export interface CausePolicy { readonly causes: readonly CauseRow[]; readonly unnamed: { readonly owner: string; readonly action: string }; readonly maxWords: number; readonly workspaceRefusalRetryMax: number }

/** Outcomes that are not failures. `handed-over` is a finished commit HQ is still publishing. */
export const FINE: readonly GoalOutcome['class'][] = ['cancelled', 'continue', 'pr', 'commit', 'closed-with-evidence', 'verified-elsewhere', 'handed-over', 'product-finding', 'past-promise'];
export const UNNAMED = 'unnamed';
/** Joins what HQ said about a refused publication to the body's own answer. Only the first part names the cause. */
export const BODY = '\nbody: ';

const text = (v: unknown, at: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`fleet-failure-causes policy: ${at} must be text`); return v; };
export function loadCausePolicy(file = join(policiesDir(), 'fleet-failure-causes.yaml')): CausePolicy {
  const d = parse(readFileSync(file, 'utf8')) as { causes?: unknown; unnamed?: Record<string, unknown>; max_words?: unknown; workspace_refusal_retry_max?: unknown };
  if (!Array.isArray(d.causes) || !d.causes.length || typeof d.max_words !== 'number') throw new Error('fleet-failure-causes policy: causes and max_words are required');
  if (typeof d.workspace_refusal_retry_max !== 'number' || !Number.isInteger(d.workspace_refusal_retry_max) || d.workspace_refusal_retry_max < 0) throw new Error('fleet-failure-causes policy: workspace_refusal_retry_max must be a non-negative integer');
  const causes = d.causes.map((row: Record<string, unknown>, i): CauseRow => {
    const at = `causes[${i}]`, classes = Array.isArray(row.classes) ? row.classes.map(String) : [];
    // «(?i)» in front of an alternative makes only that alternative ignore case.
    const match = row.match === undefined ? [] : text(row.match, `${at}.match`).split('|(?i)').map((part, n) => new RegExp(part.replace(/^\(\?i\)/, ''), n > 0 || part.startsWith('(?i)') ? 'iu' : 'u'));
    if (!classes.length && !match.length) throw new Error(`fleet-failure-causes policy: ${at} fits nothing`);
    if (row.way !== undefined && !WAYS.includes(row.way as Way)) throw new Error(`fleet-failure-causes policy: ${at}.way is not one of ${WAYS.join(', ')}`);
    return { ...(row.way === undefined ? {} : { way: row.way as Way }), cause: text(row.cause, `${at}.cause`), classes, match, owner: text(row.owner, `${at}.owner`), action: text(row.action, `${at}.action`) };
  });
  return { causes, maxWords: d.max_words, workspaceRefusalRetryMax: d.workspace_refusal_retry_max, unnamed: { owner: text(d.unnamed?.owner, 'unnamed.owner'), action: text(d.unnamed?.action, 'unnamed.action') } };
}

/** The first row that fits. The words decide before the class: a class is what the conductor did next, not why the body failed. */
export function causeOf(o: Pick<GoalOutcome, 'class' | 'failureClass' | 'reason'>, p: CausePolicy): Pick<CauseRow, 'cause' | 'owner' | 'action'> {
  const said = o.reason.split(BODY)[0]!.replaceAll('\\n', '\n').trim();
  const row = p.causes.find(c => c.match.some(m => m.test(said))) ?? p.causes.find(c => c.classes.includes(o.failureClass ?? '') || c.classes.includes(o.class));
  return row ? { cause: row.cause, owner: row.owner, action: row.action } : { cause: UNNAMED, ...p.unnamed };
}

/** Name every failed row that has no cause yet. Returns the rows named now. */
export function nameFailures(rows: readonly GoalOutcome[], p: CausePolicy): GoalOutcome[] {
  const now = rows.filter(o => !FINE.includes(o.class) && !o.cause);
  for (const o of now) Object.assign(o, causeOf(o, p));
  return now;
}
