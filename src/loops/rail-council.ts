import { appendFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DecisionEntry, DecisionLedger } from '../decisions/decision-ledger.js';
import { projectRail, readRailRows } from '../kit/stage-ledger/rail.js';
import { withFileLockSync } from '../storage/file-lock.js';
import { landingPolicy } from './rail-landing-policy.js';
import { decisions, receipts } from './rail-landing.js';

/** RAIL-COUNCIL-VETO: one seat's approval installs, one seat's veto stops it until the install writes to a host. */
interface Row { at?: string; pair?: string; batch?: string; decision?: string; card?: string; writing?: string; rolledBack?: string; limitStop?: string; veto?: string }
const log = (root: string) => join(root, 'loops/rail-council.jsonl'); // install starts, rollbacks and late vetoes; the decisions keep their own ledger
const read = (file: string): Row[] => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const rows = (root: string) => read(decisions(root));
const locked = <T>(root: string, work: () => T) => {
  mkdirSync(join(root, 'loops'), { recursive: true });
  return withFileLockSync(join(root, 'loops/rail-council.lock'), work);
};
export const withCouncilLock = locked;
const put = (file: string, row: Row & Record<string, unknown>) => appendFileSync(file, JSON.stringify(row) + '\n');

/** An approval counts when it names a council seat and every security file of the card. A person's answer always counts. */
export function approvalGap(entry: Pick<DecisionEntry, 'decidedBy' | 'note'>, files: readonly string[]): string | null {
  const by = entry.decidedBy;
  if (by?.kind !== 'auto') return null;
  if (!landingPolicy().council.members.includes(by.agent)) return `${by.agent} is not a council seat`;
  const unread = files.filter(f => !(entry.note ?? '').includes(f));
  return unread.length ? `the note does not name ${unread.join(', ')}` : null;
}

const matchesSha = (row: Row, sha: string) => Boolean(row.pair?.endsWith('..' + sha) || row.batch?.endsWith('..' + sha));
const targetMatchesSha = (target: string | null | undefined, sha: string | undefined) =>
  Boolean(target && sha && (target === sha || target.endsWith(sha) || (sha.length >= 12 && target.endsWith(sha.slice(0, 12)))));

/** Defaults actually installed with no counted answer, out of all council questions decided in the last 30 days. */
export function unreadDefaults(root: string, now: Date): { unread: number; asked: number } {
  const latestByCard = new Map<string, Row>();
  for (const r of rows(root)) {
    if (!r.card || !r.decision) continue;
    if (+now - Date.parse(r.at ?? '') >= 30 * 86_400_000) continue;
    latestByCard.set(r.card, r);
  }
  const recent = [...latestByCard.values()];
  const installed = projectRail(readRailRows(root)).entries.filter(e => e.outcome === 'ok' || e.hq?.outcome === 'ok');
  const unread = recent.filter(r => {
    if (r.decision !== 'council-timeout-default') return false;
    const pairSha = r.pair?.split('..')[1];
    const batchSha = r.batch?.split('..')[1];
    return installed.some(e => {
      const target = e.outcome === 'ok' ? e.target : e.hq?.target;
      return targetMatchesSha(target, pairSha) || targetMatchesSha(target, batchSha);
    });
  }).length;
  return { unread, asked: recent.length };
}

/** Read-only check for whether a SHA is already vetoed before preparing host writes. */
export function installVeto(root: string, sha: string): string | null {
  return locked(root, () => {
    const row = rows(root).filter(r => matchesSha(r, sha) && r.decision).at(-1);
    return row?.decision === 'reject' ? `vetoed by the council: ${row.veto ?? row.card ?? 'reject'}` : null;
  });
}

/** Called right as the first host write starts, under the council lock. A veto recorded by then wins; one recorded later is for the next question. */
export function beginInstallWrites(root: string, sha: string, onStart?: () => void, now = new Date()): string | null {
  return locked(root, () => {
    const all = rows(root), row = all.filter(r => matchesSha(r, sha) && r.decision).at(-1);
    if (row?.decision === 'reject') return `vetoed by the council: ${row.veto ?? row.card ?? 'reject'}`;
    if (row?.card) put(log(root), { at: now.toISOString(), writing: sha, card: row.card });
    onStart?.();
    return null;
  });
}

/** The rail put DESIRED back from this commit. The council's question moves on to a newer one (RAIL-ASKS-AFTER-ROLLBACK). */
export const installRolledBack = (root: string, sha: string, now = new Date()): void =>
  locked(root, () => put(log(root), { at: now.toISOString(), rolledBack: sha }));

/** The first time a server's own limit stops a commit, the commit may be tried once more. The second time it waits for a newer one. */
export const installLimitStop = (root: string, sha: string, now = new Date()): boolean => locked(root, () => {
  if (read(log(root)).some(r => r.limitStop === sha)) return false;
  put(log(root), { at: now.toISOString(), limitStop: sha });
  return true;
});

export type VetoResult = { outcome: 'stopped' } | { outcome: 'too-late'; review: string };
export function veto(root: string, ledger: DecisionLedger, input: { card: string; seat: string; why: string }, now = new Date()): VetoResult {
  const p = landingPolicy(), why = input.why.trim();
  if (!p.council.members.includes(input.seat)) throw new Error(`${input.seat} is not a council seat (${p.council.members.join(', ')})`);
  if (!why) throw new Error('a veto needs a reason');
  const entry = ledger.show(input.card), ref = entry.refs?.find(r => r.startsWith('rail-install:'));
  if (!ref) throw new Error(`${input.card} is not an install question`);
  const batch = ref.slice('rail-install:'.length), by = { kind: 'auto' as const, agent: input.seat, delegation: 'rail council veto' };
  return locked(root, () => {
    const all = rows(root), said = `${input.seat}: ${why}`;
    const pair = all.filter(r => r.card === input.card && r.pair).at(-1)?.pair
      ?? read(receipts(root)).filter(r => r.card === input.card && r.pair).at(-1)?.pair
      ?? entry.scqa.s.match(/^Pending operations range ([a-f0-9]+\.\.[a-f0-9]+)$/iu)?.[1]
      ?? batch;
    if (read(log(root)).some(r => r.card === input.card && r.writing)) {
      put(log(root), { at: now.toISOString(), card: input.card, veto: said, late: true });
      const review = ledger.raiseOnce({ title: 'Review rolling back ' + pair.split('..')[1]!.slice(0, 12), category: 'scope', raisedBy: { agent: input.seat },
        refs: ['rail-rollback-review:' + batch], scqa: { s: 'Installed range ' + pair, c: `Vetoed after the install had started · ${said}`.replace(/\s+/gu, ' '),
          q: 'Should HQ go back to the build before it?', a: 'Keep it unless the reason holds' },
        options: [{ key: 'a', label: 'Keep', consequence: 'Nothing changes' }, { key: 'b', label: 'Roll back', consequence: 'Run eln rail rollback and install the previous build' }],
        recommendation: { option: 'a', why: 'The install passed its checks' } }, 'rail-rollback-review:' + batch);
      return { outcome: 'too-late' as const, review: review.id };
    }
    put(decisions(root), { at: now.toISOString(), pair, batch, decision: 'reject', card: input.card, veto: said });
    if (entry.status === 'open') ledger.decide(input.card, 'b', by, why);
    return { outcome: 'stopped' as const };
  });
}
