// Card status lines (LAND-REVIEW-WAIVER-DELEGATION) — a tiny leaf module so read-only CLIs (decisions list --kind) need not load
// the card service. Writers: the land graph's review-waiver steps · reader: the card service (edits) and the decisions list.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Status lines another process adds to a card (e.g. «✅ 서명됨 · 사유 · 열차 탑승» · «🚆 착지됨») — the card service edits every
 *  card it sent on its next tick. One JSON line per status under the ledger's directory. */
export const cardStatusPath = (stateDir: string): string => join(stateDir, 'decisions', 'card-status.jsonl');
export function appendCardStatus(stateDir: string, id: string, line: string, now = new Date()): void {
  const p = cardStatusPath(stateDir);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, JSON.stringify({ at: now.toISOString(), id, line: line.replace(/\s+/g, ' ').trim().slice(0, 200) }) + '\n');
}
export function readCardStatus(stateDir: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let text = '';
  try { text = readFileSync(cardStatusPath(stateDir), 'utf8'); } catch { return out; }
  for (const l of text.split('\n')) {
    try { const j = JSON.parse(l) as { id?: unknown; line?: unknown }; if (typeof j.id === 'string' && typeof j.line === 'string') out.set(j.id, [...(out.get(j.id) ?? []), j.line]); } catch { /* skip */ }
  }
  return out;
}
