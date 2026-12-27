// FLEET-PRS-LAND-BY-THEMSELVES: a pull request the fleet opened reaches main without a hand, also when it changes source.
// S: the system landed docs and added tests only, for a part of the PR numbers. Q: on 12-23 14 of 18 green fleet PRs waited for the hand line, eight
//    of them without a line there. A (DIRECTOR 12-23): a fleet PR may also bring the kinds of `system_lands.fleet.kinds`, whatever its number.
// Every other gate stays: the same green head, the review, the holds, the merge with main, the merge lock. The first `fleet.left` landings are
// counted apart; then it stops and writes `train.fleet-stopped` with their numbers. Share 0 stops the fleet's PRs too.
// Whose PR it is: the conductor's ledger only, never a title. The GitHub login is shared by every seat, so an author proves nothing here.
// 세 얼굴: 관측 = train.fleet-landed · train.fleet-stopped / 판단 근거 = fleetHead ⊕ handPath / 수복과 인계 = everything else is the hand line's.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { budgetSpentWait, loadReviewHoldPolicy, reviewFirstNeed } from '../review-hold.js';
import { readLargeJson } from '../../kit/large-json.js';

interface Books { goals?: Record<string, { pr?: number; ship?: { branch?: string } }>; pregates?: Record<string, { pr: number; head?: string }> }
const OWN_BRANCH = /^(fleet|capsule)\//;
let read: { key: string; books: Books } | undefined;

/** The fleet opened this PR from a branch of its own for a goal in its ledger, and this head went through the fleet's gate. */
export function fleetHead(stateRoot: string, pr: number, head: string, /** `head` is its first digits, as a queue line has it: enough to look at a PR, not to land it */ short = false): boolean {
  try {
    const file = join(stateRoot, 'loop-agents', 'fleet-conductor', 'ledger.json'), s = statSync(file), key = `${file} ${s.mtimeMs} ${s.size}`;
    if (read?.key !== key) {
      const all = readLargeJson<Books>(file);   // the train keeps only what it asks: the goals' texts are most of the file
      read = { key, books: { goals: Object.fromEntries(Object.entries(all.goals ?? {}).flatMap(([id, g]) => Number(g.pr) > 0 ? [[id, { pr: g.pr!, ship: { branch: g.ship?.branch ?? '' } }]] : [])),
        pregates: Object.fromEntries(Object.entries(all.pregates ?? {}).map(([id, r]) => [id, { pr: r.pr, head: r.head }])) } };
    }
    const { goals = {}, pregates = {} } = read.books;
    return Object.values(goals).some(g => Number(g.pr) === pr && OWN_BRANCH.test(g.ship?.branch ?? '')) && Object.values(pregates).some(r => r.pr === pr && (r.head === head || (short && head.length >= 12 && !!r.head?.startsWith(head))));
  } catch { return false; }
}

/** A path a person lands: secrets, permissions, money, deletion, a customer's PC, real input, the gate itself. The lists are the review gate's own. */
export function handPath(files: readonly string[], /** leave the review-first paths out: what no review opens */ hard = false): string | null {
  const policy = loadReviewHoldPolicy();
  return budgetSpentWait(files, { security: 0 }, policy) ?? (hard ? null : reviewFirstNeed(files, policy));
}
