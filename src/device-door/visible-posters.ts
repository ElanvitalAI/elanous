import type { WorkItem } from './wire.js';
const SHEETS = 10, SHEET_MOST = 4000; // not-policy: ten bounded sheets fit in one message of the door
/** Only the already checked, bounded shapes leave the door. */
export function visiblePosters(sheets: readonly string[]): NonNullable<WorkItem['result']> {
  const items = sheets.slice(0, SHEETS).map((s) => s.length <= SHEET_MOST ? s : '');
  return { kind: 'posters', items, text: `포스터 ${items.filter(Boolean).length}장` };
}
