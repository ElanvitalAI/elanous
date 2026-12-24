import { appendFileSync } from 'node:fs';
import { cheapChecks, headRow, leaveSlow } from '../../kit/gate-desk/cheap-check.js';
import { submit, TERMINAL, type Job } from '../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../kit/gate-desk/live.js';
import { liveMain } from './hand-compare.js';
import { askedOf } from './hand-back.js';

/** SYSTEM-MEASURES-ITS-SHARE. S: a PR boards on a pregate GREEN. C: on 12-24 158 of the newest 200 PRs never had one, and where there was one it came after
 *  18 minutes; the hand line had landed the PR by then, so the system was left with old PRs that conflict. Q: how does a new PR of the system's share reach it?
 *  A: the hand line asks about a PR before it measures it (`eln land train share <pr>@<head>`). A PR that is the system's is measured by the desk at once, and
 *  the desk's own GREEN is its ticket: the same rules, tests, isolation and public-copy check the hand line lands on, and the one the merge door reads.
 *  Observation: `train.desk-asked`, then `train.green-intake` with the ticket. Decision: only a result the check program wrote, for this very head, younger
 *  than `freshness.desk_green_lands_min` (0 = off, as before). Recovery: a RED, a desk with no room for a PR that has no receipt, a desk that cannot be asked, or two checks without a result hand the PR back. */
const PREFIX = 'desk-', TRIES = 2;   // not-policy: the same head without a result twice is not the server's bad luck
/** A ticket that is no receipt of its own: it stands for one exact head. */
export const headTicket = (receipt: string): boolean => /^(?:opwaiver|desk|hand)-/.test(receipt);
export const deskTicketName = (receipt: string): boolean => receipt.startsWith(PREFIX);

export function deskTickets(stateRoot: string, maxAgeMs: () => number, now: () => number = Date.now) {
  const young = (row: Job | undefined): row is Job => row?.result?.rc === 0 && now() - Date.parse(row.endedAt ?? '') <= maxAgeMs();
  const name = (row: Job): string => `${PREFIX}${row.params.pr}-${row.params.head!.slice(0, 12)}`;
  const jobs = () => liveDeskStore(stateRoot).list('cheap-check-');
  return {
    ticket(pr: number, head: string): string | undefined {
      const row = maxAgeMs() > 0 ? headRow(jobs(), pr, head) : undefined;
      return young(row) ? name(row) : undefined;
    },
    /** What the desk last measured of this very head, and when. */
    last(pr: number, head: string): { red: boolean; at: number } | undefined {
      const row = maxAgeMs() > 0 ? headRow(jobs(), pr, head) : undefined;
      return row ? { red: row.result?.rc !== 0, at: Date.parse(row.endedAt ?? '') } : undefined;
    },
    /** The desk's newest result of this very head is RED, whatever the age and whether its GREENs land alone. */
    isRed(pr: number, head: string): boolean { const row = headRow(jobs(), pr, head); return !!row && row.result?.rc !== 0; },
    /** Only PRs the hand line asked about and left to the system. */
    scan(since: number) {
      const asked = maxAgeMs() > 0 ? askedOf(stateRoot) : [], all = asked.length ? jobs() : [];
      return asked.flatMap(({ pr, head }) => {
        const row = headRow(all, pr, head), at = Date.parse(row?.endedAt ?? '');
        return young(row) && at >= since ? [{ pr, head: row.params.head!, at, receipt: name(row) }] : [];
      });
    },
  };
}

/** The check of this head that has not ended. */
export const openCheck = (stateRoot: string, pr: number, head: string): string | undefined =>
  liveDeskStore(stateRoot).list('cheap-check-').find(j => j.params.pr === String(pr) && j.params.head === head && !TERMINAL.has(j.status))?.key;

/** The hand line has asked about a PR that is the system's: measure it, once. A word back = the hand line takes it now, and why. */
export function askDesk(paths: { stateRoot: string; repo: string; ledgerFile: string }, pr: number, full: string | null, maxAgeMs: number, now = Date.now(), /** no more checks are asked for while this many wait at the desk */ waitingMax = Infinity, /** the system can board this head now, without the desk */ holds: () => boolean = () => false): string | undefined {
  if (!(maxAgeMs > 0)) return undefined;
  try {
    const main = liveMain(paths.repo);
    if (!full || !main) throw Error('git cannot name the head or main');
    const store = liveDeskStore(paths.stateRoot), all = store.list('cheap-check-'), mine = all.filter(j => j.params.pr === String(pr) && j.params.head === full), row = headRow(mine, pr, full);
    if (row?.result?.rc === 1) return `the desk's check is RED: ${(row.result.outTail ?? '').split('\n')[0]!.slice(0, 160)}`;
    if (row && now - Date.parse(row.endedAt ?? '') <= maxAgeMs || mine.some(j => !TERMINAL.has(j.status))) return undefined;
    // One job per main: another try of the same main is the same row with a higher attempt.
    const without = mine.filter(j => j.status === 'failed' || j.status === 'lost').reduce((n, j) => n + j.attempt, 0);
    if (without >= TRIES) return `the desk had no result ${without} times`;
    // ASK-FEW (12-24 11:50): 250 questions in one command became 145 checks at once, and the other checks lost their servers.
    // TAKES-WHAT-IT-MEASURES (12-24 13:27): such a PR stayed the system's with no check of it anywhere. #54724 waited so beside a GREEN of the hand line, and with it
    // each one whose pregate main had passed over. No room, and nothing in hand to board on = the hand line's, at once.
    // Only checks the system asked for count: 11 of the 14 that waited at 13:54 were comparisons of the hand line's own results, which stand behind on purpose.
    if (all.filter(j => j.status === 'queued' && j.by === 'land-train').length >= waitingMax) return holds() ? undefined : `the desk has no room for its check (${waitingMax} wait), and it has no receipt`;
    // A finished job answers for its main however old it is: a GREEN past its age is asked for again by name.
    const aged = row?.params.main === main ? row : undefined, kinds = loadJobKinds();
    if (aged) submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: String(pr), head: full, main, protocol: aged.params.protocol!, regate: `aged-${Date.parse(aged.endedAt ?? '')}`, ...leaveSlow(all, mine, now) } }, now);
    const asked = cheapChecks(store, kinds, main, [{ pr, head: full }], now);
    if (!asked.waiting) return `the desk does not measure it again: ${asked.detail.slice(0, 160)}`;
    appendFileSync(paths.ledgerFile, JSON.stringify({ at: new Date(now).toISOString(), event: 'train.desk-asked', pr, head: full.slice(0, 12), main, ...(aged ? { again: 'aged' } : without ? { again: 'no result' } : {}), why: asked.detail.slice(0, 160) }) + '\n');
    return undefined;
  } catch (e) { return `the desk cannot be asked: ${String(e).slice(0, 160)}`; }
}
