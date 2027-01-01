// TEST-LOST-WITHOUT-A-WORD. S: the cell of a red test ends when a landing took the test away. C: some landings drop a test, say nothing of it, and the code it
// looked at is still there. Q: how many are that? A: each ending is a line of tests-gone.jsonl; once a day OP gets the count with test and commit (DIRECTOR 12-31).
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendOnce } from '../msg/append-once.js';
import { openMsgStore } from '../msg/msg-store.js';
import type { TestGone } from './test-gone.js';

export interface GoneTest extends TestGone { readonly cell: string; readonly test: string }
const DAY = 86_400_000, NAMED = 20; // not-policy: names in one letter, the rest is counted
const fileOf = (root: string): string => join(root, 'gate-desk', 'tests-gone.jsonl');

export function noteTestsGone(root: string, gone: readonly GoneTest[], now: Date): void {
  if (!gone.length) return;
  mkdirSync(join(root, 'gate-desk'), { recursive: true });
  appendFileSync(fileOf(root), gone.map(g => JSON.stringify({ at: now.toISOString(), ...g }) + '\n').join(''));
}

/** One letter a day with the tests of the last 24 hours. Nothing was ever ended this way = no letter. */
export function tellTestsLost(root: string, now: Date): 'told' | 'told before' | 'nothing yet' {
  let text: string;
  try { text = readFileSync(fileOf(root), 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'nothing yet'; throw error; }
  const rows = text.split('\n').flatMap(line => { try { return line ? [JSON.parse(line) as GoneTest & { at: string }] : []; } catch { return []; } }).filter(r => +now - Date.parse(r.at) < DAY);
  const lost = rows.filter(r => r.lost), key = `tests-lost:${now.toISOString().slice(0, 10)}`; // not-policy: the date part
  mkdirSync(join(root, 'msg'), { recursive: true });
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  try {
    return appendOnce(store, key, () => ({ from: 'RECOVERY', to: 'OP', intent: 'info', needsAck: false, refs: [key],
      body: [`Tests lost without a word in 24 hours: ${lost.length} of ${rows.length} red tests that main no longer has. A landing took them away, says nothing of it, and the code they looked at is still there.`,
        ...lost.slice(0, NAMED).map(r => `- ${r.test} · ${r.commit.slice(0, 12)}${r.pr ? ` (#${r.pr})` : ''} · still there: ${r.lost}`), ...(lost.length > NAMED ? [`… and ${lost.length - NAMED} more in gate-desk/tests-gone.jsonl`] : [])].join('\n') })).fresh ? 'told' : 'told before';
  } finally { store.close(); }
}
