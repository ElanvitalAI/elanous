// A partial away account: only kinds with a known outcome are classified.
import type { NoticeLedger } from './notice-ledger.js';
import { noticeKind } from './notice-policy.js';

const completed = new Set(['answer_done', 'schedule_done', 'task_done', 'share_answer_done', 'room_done', 'event_rule_result', 'event_rule_work_done', 'decision_over']);
const failed = new Set(['answer_failed', 'schedule_failed', 'task_failed', 'share_answer_failed', 'event_rule_failed', 'event_rule_told_failed', 'event_rule_work_failed']);

const AWAY_MS = 2 * 60 * 60 * 1000; // not-policy: two-hour away-card threshold
const MIN_HAPPENINGS = 2; // not-policy: minimum account size for the card

export function awaySinceComputerView(ledger: NoticeLedger, now = Date.now()) {
  const since = ledger.awayView();
  const groups: { failed: { key: string; name: string; url: string; at: number }[]; completed: { key: string; name: string; url: string; at: number }[]; waiting: { key: string; name: string; url: string; at: number }[] } = { failed: [], completed: [], waiting: [] };
  if (since === null || now - since <= AWAY_MS) return { since, ...groups, through: now };
  for (const row of ledger.sinceAwayView(since)) {
    if (row.cleared || row.opened_at !== null) continue;
    const group = failed.has(row.kind) ? groups.failed : completed.has(row.kind) ? groups.completed : noticeKind(row.kind).waits && row.over_at === null ? groups.waiting : undefined;
    if (group) group.push({ key: row.key, name: row.name, url: row.url, at: row.at });
  }
  if (groups.failed.length + groups.completed.length + groups.waiting.length < MIN_HAPPENINGS) return { since, failed: [], completed: [], waiting: [], through: now };
  return { since, ...groups, through: now };
}
