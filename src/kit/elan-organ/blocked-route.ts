// kit/elan-organ/blocked-route — where an organ's «the world refuses a part» question goes (ORGAN-BLOCKED-ROUTE · 대표 12-06
// «에이전트가 자생 해결할 일은 대표 카드로 띄우지 말 것»).
//
// S: a permanent door refusal (a code body outside a repo · a missing template) asks its owner once per reason — but «once» lived in
//    one organ run's memory, and land-repair runs every 30 min: 12-06 the HQ got six identical crown cards (D-20261206-01…06) for
//    the same refusal, each from a new run.
// C: the question is an operational part failure — its owner is the organ's run owner (decision-routing.yaml kinds.organ-part-refused
//    → RUN-DOCTOR), not the crown — and its dedupe must outlive the run.
// A: one state row per (organ ⊕ refusal reason) under the organ dir · first sight = one deduped mail to the routed owner (delegated
//    · due_min) · the same reason again inside the deadline = wait, nothing new · past the deadline = ONE decision card (the ladder's
//    top) re-used by every later run · a decided / withdrawn card or a stale row (stale_h) opens a new episode.
//    A first_class route (the table names OP / CROWN) goes straight to the card, as before.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { brainCallError } from '../brain-door/door.js';

export const ORGAN_BLOCKED_KIND = 'organ-part-refused';
/** CUSTOMER-NO-INTERNAL-DECISION-CARD — an organ's own trouble (a part that cannot start · a unit that keeps failing) is a question for
 *  the people who run the federation. On a PC with no federation file nobody holds that duty: it is written to the log, never shown as a
 *  decision (12-24: a person who pressed one button got «Elanous Design organ — the world refuses a part»). The organ's questions about
 *  its result (sign-off · judgment) stay the person's own. */
export const ORGAN_RECORDED_ONLY = 'recorded on this PC';
/** A federation file, not a workspace file: a person who arranges their own terminal spaces has that one too. */
export const inFederation = (declaration: string | undefined): boolean => declaration !== undefined && /^federation\./.test(basename(declaration));
export const isOrganTrouble = (node: string): boolean => node === 'world-blocked' || node.startsWith('unit-blocked:');

/** BRAIN-WAIT-IS-NOT-A-QUESTION (12-25 07:03: 42 decision cards in 14 minutes for one part that had no brain). A brain that is full, held or
 *  cannot be reached comes back by itself: the part waits for it. */
export const waitsForBrain = (reason: string): boolean => brainCallError(reason) !== null;

/** A row older than this (hours) with no open card starts a fresh episode (the owner is told again once a day at most). */
export const ORGAN_BLOCKED_STALE_H = 24; // not-policy: the re-tell period of one unresolved refusal

export interface BlockedRow {
  readonly key: string; readonly episode: number; readonly firstAt: string; readonly owner: string;
  readonly mail: number | null; readonly card: string | null; readonly problem: string;
}
export interface BlockedRoute { readonly to: string; readonly dueMin: number; readonly tier: string }
export type BlockedPlan =
  | { readonly action: 'mail'; readonly row: BlockedRow }
  | { readonly action: 'wait'; readonly row: BlockedRow }
  | { readonly action: 'card'; readonly row: BlockedRow }
  | { readonly action: 'reuse-card'; readonly row: BlockedRow };

/** One stable key per organ ⊕ refusal reason (the run stamp is never in it). */
export function blockedKey(organ: string, problem: string): string {
  const norm = problem.replace(/\s+/gu, ' ').trim().toLowerCase();
  return `organ-blocked:${organ}:${createHash('sha1').update(norm).digest('hex').slice(0, 12)}`;
}

/** The ref of one episode's mail / card. */
export const episodeRef = (row: Pick<BlockedRow, 'key' | 'episode'>): string => `${row.key}#e${row.episode}`;

const CROWN_SIDE = new Set(['OP', 'CROWN', 'CEO']);

/** Pure: what to do with one refusal now. `cardStatus` = the row's card on the ledger (null = no card / unknown). */
export function planBlockedAsk(prev: BlockedRow | null, input: { readonly organ: string; readonly problem: string; readonly nowMs: number;
  readonly route: BlockedRoute; readonly cardStatus: 'open' | 'decided' | 'withdrawn' | null; readonly staleH?: number }): BlockedPlan {
  const key = blockedKey(input.organ, input.problem);
  const now = new Date(input.nowMs).toISOString();
  const fresh = (episode: number): BlockedPlan => {
    const row: BlockedRow = { key, episode, firstAt: now, owner: input.route.to, mail: null, card: null, problem: input.problem };
    return CROWN_SIDE.has(input.route.to.toUpperCase()) ? { action: 'card', row } : { action: 'mail', row };
  };
  if (!prev || prev.key !== key) return fresh(1);
  if (prev.card) {
    if (input.cardStatus === 'open' || input.cardStatus === null) return { action: 'reuse-card', row: prev };
    return fresh(prev.episode + 1); // answered (retry · stop) or withdrawn — a refusal seen again is a new episode
  }
  const age = input.nowMs - Date.parse(prev.firstAt);
  if (!Number.isFinite(age) || age >= (input.staleH ?? ORGAN_BLOCKED_STALE_H) * 3_600_000) return fresh(prev.episode + 1);
  if (age >= input.route.dueMin * 60_000) return { action: 'card', row: prev };
  return { action: 'wait', row: prev };
}

export interface BlockedRowsFile { readonly v: 1; readonly rows: Record<string, BlockedRow> }

export function readBlockedRows(path: string): Record<string, BlockedRow> {
  try {
    if (!existsSync(path)) return {};
    const f = JSON.parse(readFileSync(path, 'utf8')) as Partial<BlockedRowsFile>;
    return f && typeof f.rows === 'object' && f.rows ? f.rows : {};
  } catch { return {}; }
}

export function writeBlockedRow(path: string, row: BlockedRow): void {
  const rows = { ...readBlockedRows(path), [row.key]: row };
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ v: 1, rows } satisfies BlockedRowsFile, null, 1)}\n`);
  renameSync(tmp, path);
}

export interface BlockedAskPorts {
  readonly statePath: string;
  readonly route: () => BlockedRoute;
  readonly cardStatus: (id: string) => 'open' | 'decided' | 'withdrawn' | null;
  /** One deduped mail to the owner (same ref → same mail) — returns its id, or null when the mail could not be written. */
  readonly mail: (to: string, ref: string, body: string) => number | null;
  /** One card on the decision ledger (same ref → same card). */
  readonly raiseCard: (ref: string) => { readonly id: string } | { readonly refused: string };
  readonly now: () => number;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

/** The live answer of one world-blocked ask: a card id (the organ reads its answer) or «delegated» (the owner fixes it; the organ waits
 *  and its next run opens the door again). */
export function askWorldBlocked(q: { readonly organ: string; readonly title: string; readonly situation: string; readonly problem: string }, p: BlockedAskPorts):
  { readonly id: string } | { readonly delegated: string } | { readonly refused: string } {
  const key = blockedKey(q.organ, q.problem);
  const prev = readBlockedRows(p.statePath)[key] ?? null;
  const route = p.route();
  const plan = planBlockedAsk(prev, { organ: q.organ, problem: q.problem, nowMs: p.now(), route, cardStatus: prev?.card ? p.cardStatus(prev.card) : null });
  p.log?.('elan.organ.blocked-route', { organ: q.organ, key, action: plan.action, episode: plan.row.episode, owner: plan.row.owner });
  if (plan.action === 'reuse-card') return { id: plan.row.card! };
  if (plan.action === 'wait') return { delegated: `${plan.row.owner}${plan.row.mail ? ` (mail #${plan.row.mail})` : ''} · since ${plan.row.firstAt}` };
  if (plan.action === 'mail') {
    const body = [`[결정 · 위임 ${ORGAN_BLOCKED_KIND} → ${route.to} · ${route.dueMin}분] ${q.title}`,
      `S: ${q.situation}`, `C: ${q.problem}`,
      `행동: 원인을 고치면 기관의 다음 실행(30분 주기)이 문을 다시 연다 — 답장·카드 필요 없음.`,
      `기한 ${route.dueMin}분 안에 같은 거절이 계속되면 결정 카드 한 장으로 올라간다(같은 사유 = 같은 카드).`].join('\n');
    const mail = p.mail(route.to, episodeRef(plan.row), body);
    if (mail === null) {
      // the owner could not be told: do not swallow it — the ladder's top hears it now
      const c = p.raiseCard(episodeRef(plan.row));
      if ('refused' in c) return c;
      writeBlockedRow(p.statePath, { ...plan.row, card: c.id });
      return c;
    }
    writeBlockedRow(p.statePath, { ...plan.row, mail });
    return { delegated: `${route.to} (mail #${mail}) · card after ${route.dueMin} min` };
  }
  const c = p.raiseCard(episodeRef(plan.row));
  if ('refused' in c) return c;
  writeBlockedRow(p.statePath, { ...plan.row, card: c.id });
  return c;
}

/** ORGAN-UNIT-IS-NO-QUESTION (12-29: 39 cards «unit blocked» stood in the ledger and nothing read their answer). A part that keeps failing is work for the one who repairs runs: one mail
 *  for each part and cause, however many formations of the organ meet it again. Never a card: a card is for what only the CEO can decide. */
export function tellUnitFailed(q: { readonly organ: string; readonly node: string; readonly title: string; readonly problem: string }, p: Pick<BlockedAskPorts, 'route' | 'mail'>): { readonly delegated: string } | { readonly refused: string } {
  const unit = q.node.slice('unit-blocked:'.length), route = p.route();
  const mail = p.mail(route.to, blockedKey(`${q.organ}:${unit}`, q.problem), [`[기관 부품 실패 → ${route.to}] ${q.title}: ${unit}`, `원인: ${q.problem}`, '행동: 원인을 고친다. 기관의 다음 편성이 이 부품을 다시 집는다. 답장은 필요 없다.'].join('\n'));
  return mail === null ? { refused: `the mail to ${route.to} could not be written` } : { delegated: `${route.to} (mail #${mail})` };
}
