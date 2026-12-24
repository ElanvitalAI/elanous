// READ-HEAD-LANDS-BY-SYSTEM (DIRECTOR 12-24 11:26).
// S: a PR that touches a path a person reads, or the desktop app, lands by hand, also after DIRECTOR read exactly this head and wrote so.
// Q: 63 of the 136 landings of 12-24 09:00 to 11:26 were such PRs. What does a hand add after the reading? It only types the merge.
// A: the reading stays the gate and the system does the merge. One row `REVIEW-<pr>-EDGE` in the rulings file names the head it was written for.
//    Another head has no row, so a new commit needs a new reading. A later void row ends it. The review of this head must be on file with nothing
//    that blocks. Everything else is as before: the green check, the holds, the merge with main, the merge lock.
// Never by this door: what `system_lands.read.keeps` names (the gate and this reader themselves, secrets, permissions, money, deletion, real input,
// what reaches a customer's PC), security-4 paths and gate code.
// 세 얼굴: 관측 = train.read-head-landed / 판단 근거 = readByDirector ⊕ keptForPerson, both asked again under the merge lock /
// 수복과 인계 = anything missing or unreadable leaves the PR with the hand line, as before.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { security4Hits } from '../../judge-butler/done-when.js';
import { gateCodeNeed, loadReviewHoldPolicy } from '../review-hold.js';

/** The kinds this door may add to the named ones. A test that checks less, or a file of no known kind, stays with a person. */
export const READ_KINDS: ReadonlySet<string> = new Set(['protected', 'desktop']);
const rulingsFile = (seatState: string): string => join(dirname(seatState), 'seats', 'OP', 'DECISIONS-OP.tsv');

let last: { key: string; rows: Map<number, string[][]> } | undefined;
function rulingsOf(seatState: string, pr: number): string[][] {
  const file = rulingsFile(seatState), s = statSync(file), key = `${file} ${s.ino} ${s.mtimeMs} ${s.size}`;
  if (last?.key !== key) {
    const rows = new Map<number, string[][]>();
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const cells = line.split('\t'), n = Number(/^REVIEW-(\d+)-/.exec(cells[1] ?? '')?.[1]);
      if (n) rows.set(n, [...rows.get(n) ?? [], cells]);
    }
    last = { key, rows };
  }
  return last!.rows.get(pr) ?? [];
}

/** DIRECTOR's last word on this very head is a reading. The key is exactly `REVIEW-<pr>-EDGE`, every signer cell says DIRECTOR, and the text begins
 *  with `@` and the first 12 digits. A later void row for this head, or for no head, ends it whoever wrote it. Not readable = no. */
export function readByDirector(seatState: string | undefined, pr: number, head: string): boolean {
  if (!seatState || !/^[0-9a-f]{40}$/.test(head)) return false;
  try {
    let read = false;
    for (const [, key = '', text = '', ...by] of rulingsOf(seatState, pr)) {
      const named = /^\s*@([0-9a-f]+)\b/.exec(text)?.[1], signers = by.map(x => x.trim()).filter(Boolean);
      const about = named === undefined || (named.length >= 7 && head.startsWith(named));
      if (/(VOID|WITHDRAWN)/.test(key) || (key === `REVIEW-${pr}-EDGE` && /^\s*(@[0-9a-f]+\s+)?무효/.test(text))) { if (about) read = false; }
      else if (key === `REVIEW-${pr}-EDGE` && named?.length === 12 && head.startsWith(named) && signers.length && signers.every(x => x === 'DIRECTOR')) read = true;
    }
    return read;
  } catch { return false; }
}

const reviewFile = (stateRoot: string, pr: number, head: string): string => join(stateRoot, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`);
export const reviewOnFile = (stateRoot: string, pr: number, head: string): boolean => existsSync(reviewFile(stateRoot, pr, head));
/** The saved review of this very head is settled, and blocks nothing. */
export function reviewIsClear(stateRoot: string, pr: number, head: string): boolean {
  try {
    const r = JSON.parse(readFileSync(reviewFile(stateRoot, pr, head), 'utf8')) as Record<string, unknown>;
    const none = (x: unknown) => Array.isArray(x) && !x.length;
    return r.headCommit === head && r.reviewed === true && r.invalid !== true && ['pass', 'warn'].includes(String(r.verdict)) && none(r.mustFix) && none(r.securityFindings);
  } catch { return false; }
}

/** Scenes, documents and the unit tests beside a product file change nothing a person guards. A ratchet's own test is a gate. */
const BESIDE = /^(src\/ux-sim|docs)\/|^src\/.*\.test\.[cm]?[jt]sx?$/;

/** The first file that keeps this PR with a person, whoever read it. */
export function keptForPerson(files: readonly string[], keeps: readonly RegExp[]): string | null {
  const plain = files.map(f => f.replace(/\\/g, '/').replace(/^(\.?\/)+/, '')), policy = loadReviewHoldPolicy();
  if (!plain.length) return 'no file is known';
  if (security4Hits(plain).length) return 'a security-4 path';
  return plain.find(f => !BESIDE.test(f) && keeps.some(k => k.test(f))) ?? gateCodeNeed(plain, policy);
}
