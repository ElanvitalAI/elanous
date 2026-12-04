// Leaf module — graphs/policies/seat-assign.yaml parse · load · the WIP takeover rule, moved verbatim from seat-assign-wip1.ts
// (which re-exports it). Imports only node and yaml (CHAIN-CUT-HAND-RAISE-LADDER).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface Wip1Policy { readonly activeWindowMs: number; readonly priorityOrder: readonly string[]; readonly unrankedAs: string;
  /** WIP1-ASSIGN-GUARD-ACTIVE: a lower cell with activity this recent (or a busy pane on it) is never displaced. */
  readonly activeRecentMs: number; readonly activePanes: readonly string[] }
export interface TakeoverPolicy { readonly replyWaitMin: number; readonly staleHours: number; readonly keepBranch: string }
/** POOL-PULL-NEEDS-SPEC: `eln work next` skips unowned cells without a done-when (the board steward lists them to OP). */
export interface PullPolicy { readonly requireDoneWhen: boolean }
export interface SeatAssignPolicy { readonly wip1: Wip1Policy; readonly takeover: TakeoverPolicy; readonly pull: PullPolicy }

export const seatAssignPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'seat-assign.yaml');

const num = (v: unknown, key: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`seat-assign policy: ${key} must be a positive number`); return v; };
const strList = (v: unknown, key: string): string[] => { if (!Array.isArray(v) || v.some(x => typeof x !== 'string')) throw new Error(`seat-assign policy: ${key} must be a list of strings`); return v as string[]; };
const str = (v: unknown, key: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`seat-assign policy: ${key} must be a string`); return v.trim(); };

/** Parse + validate (pure). A missing or malformed value throws — a broken policy is loud, never silently defaulted. */
export function parseSeatAssignPolicy(text: string): SeatAssignPolicy {
  const y = (parse(text) ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const w = y.wip1 ?? {}, t = y.takeover ?? {}, pl = y.pull ?? {};
  // pull.requireDoneWhen: absent = true (the default behaviour); present and not a boolean = loud.
  if (pl.requireDoneWhen !== undefined && typeof pl.requireDoneWhen !== 'boolean') throw new Error('seat-assign policy: pull.requireDoneWhen must be true or false');
  const order = w.priority_order;
  if (!Array.isArray(order) || !order.length || order.some(p => typeof p !== 'string')) throw new Error('seat-assign policy: wip1.priority_order must be a list of priorities');
  const priorityOrder = (order as string[]).map(p => p.trim().toUpperCase());
  const unrankedAs = str(w.unranked_as, 'wip1.unranked_as').toUpperCase();
  if (!priorityOrder.includes(unrankedAs)) throw new Error('seat-assign policy: wip1.unranked_as must be one of wip1.priority_order');
  return {
    wip1: { activeWindowMs: num(w.active_window_min, 'wip1.active_window_min') * 60_000, priorityOrder, unrankedAs,
      activeRecentMs: num(w.active_recent_min, 'wip1.active_recent_min') * 60_000, activePanes: strList(w.active_panes, 'wip1.active_panes').map(p => p.toUpperCase()) },
    takeover: { replyWaitMin: num(t.reply_wait_min, 'takeover.reply_wait_min'), staleHours: num(t.stale_hours, 'takeover.stale_hours'), keepBranch: str(t.keep_branch, 'takeover.keep_branch') },
    pull: { requireDoneWhen: pl.requireDoneWhen !== false },
  };
}

let cached: { path: string; policy: SeatAssignPolicy } | null = null;
export function loadSeatAssignPolicy(path = seatAssignPolicyPath()): SeatAssignPolicy {
  if (cached?.path === path) return cached.policy;
  if (!existsSync(path)) throw new Error(`seat-assign policy missing: ${path}`);
  const policy = parseSeatAssignPolicy(readFileSync(path, 'utf8'));
  cached = { path, policy };
  return policy;
}

/** POOL-PULL-NEEDS-SPEC — `pull.requireDoneWhen` of the shipped policy; an unreadable policy keeps the default (true). */
export function livePullRequiresDoneWhen(): boolean {
  try { return loadSeatAssignPolicy().pull.requireDoneWhen; } catch { return true; }
}

/** The uncommitted-WIP takeover rule — one sentence every coordinator prompt and writer answer uses (OPS-RULES 11-27). */
export function wipTakeoverRule(p: TakeoverPolicy): string {
  return `Someone else's uncommitted WIP blocking a cell: send its owner one line → no reply in ${p.replyWaitMin} min → keep a preservation copy `
    + `(branch ${p.keepBranch}, or \`git stash push -u -m <tag>\` with the stash SHA recorded) → take it over. WIP untouched for ${p.staleHours} h: `
    + 'take it over at once the same way. Reading and copying WIP is always allowed — never answer «preserve the existing WIP, do not touch it».';
}

/** The rule from the policy file; a broken file names itself instead of a rule (the prompt still renders). */
export function liveWipTakeoverRule(): string {
  try { return wipTakeoverRule(loadSeatAssignPolicy().takeover); }
  catch (error) { return `Uncommitted-WIP takeover rule: see graphs/policies/seat-assign.yaml (unreadable: ${String(error).slice(0, 80)}).`; }
}
