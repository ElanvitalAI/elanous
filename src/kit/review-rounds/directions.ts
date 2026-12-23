import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { security4Hits } from '../../judge-butler/done-when.js';
import { loadActDoors } from '../elan-organ/act-doors.js';
import type { OpenPrRecord } from '../gh-governor/open-pr-snapshot.js';
import { writeJsonAtomic } from '../homeostasis/ledger.js';
import { withReviewLoopStateLock } from '../review-loop/engine.js';
import { sameDeltaWording } from '../review-loop/delta-prior.js';
import { legacyReviewSecurityCount, readReviewProof } from '../review-loop/proof.js';
import { readPrReviewRows, type SavedRow } from '../review-loop/r1-eval.js';
import { appendRoundsLedger, directionRequiredRowOf, directionRow, directionRowOf, loadReviewRoundsPolicy, readRoundsLedger,
  type MergeFact, type ReviewRoundsField, type ReviewRoundsPolicy, type RoundsLedgerRow } from './index.js';
import type { PostPort } from './live.js';

function musts({ row }: SavedRow) {
  if (row.invalid || row.findingsUnparsed || !Array.isArray(row.mustFix)
    || !row.mustFix.every(x => typeof x === 'string' && x.trim())) return null;
  const raw = row.roundMusts;
  if (raw !== undefined && (!Array.isArray(raw) || !raw.every(x => typeof x === 'string' && x.trim()))) return null;
  return Array.isArray(raw) && raw.length > row.mustFix.length ? raw as string[] : row.mustFix as string[];
}

/** When each waiting head was last measured. Only the order depends on it, so an unreadable file means nobody was measured yet. */
function lastReads(file: string): Record<string, number> {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> | null;
    return Object.fromEntries(Object.entries(v ?? {}).filter((e): e is [string, number] => Number.isFinite(e[1])));
  } catch { return {}; }
}

const unread = (m: MergeFact | null | undefined) => !m?.mergeable || m.mergeable === 'UNKNOWN';

/** `read` = the merge fact read now. It is used only when the review saved none (GitHub answers UNKNOWN while main keeps moving). */
function recommend(history: SavedRow[], files: OpenPrRecord['files'], p: ReviewRoundsPolicy, read?: MergeFact | null) {
  const { row } = history.at(-1)!;
  const f = row.reviewRounds as ReviewRoundsField | undefined;
  const proof = readReviewProof(row);
  if (!f?.r1Core || !Number.isSafeInteger(f.round) || f.round < 1 || f.round > history.length
    || f.course?.provisional
    || !files?.length || !files.every(x => x.path) || proof.invalidFindings) return;
  const merge = unread(f.merge) ? read : f.merge;
  if (!merge?.mergeable || merge.mergeable === 'UNKNOWN') return;
  const { total, open } = f.r1Core;
  if (![total, open].every(Number.isSafeInteger) || open < 0 || total < open) return;
  const rounds = history.slice(-f.round), lists = rounds.map(musts);
  if (lists.some(x => !x) || rounds.some(r => legacyReviewSecurityCount(r.row) === undefined)) return;
  const current = lists.at(-1)!;
  const edges = proof.findings?.filter(x => !x.fixed && x.class === 'edge').length ?? 0;
  if (!current.length && !edges) return;
  const previous = lists.at(-2) ?? [];
  const repeated = current.filter(x => previous.some(y => sameDeltaWording(x, y))).length;
  const counts = lists.map(x => x!.length), delta = current.length - counts[0]!;
  const closedShare = total ? (total - open) / total : 1;
  const security4 = security4Hits(files.map(x => x.path)).length > 0 || rounds.some(r => legacyReviewSecurityCount(r.row) !== 0);
  const conflicting = p.conflictMergeable.includes(merge.mergeable) || p.behindMergeStates.includes(merge.mergeStateStatus ?? '');
  const split = closedShare >= p.mostlyClosed && edges > 0 && Array.isArray(row.mustFix) && !row.mustFix.length && !proof.findings?.some(x => !x.fixed && x.class === 'core');
  const choice = f.hold ? 'prerequisite' : conflicting ? 'smart-merge'
    : current.length && current.every(x => p.envMarkers.some(m => m.test(x))) ? 're-pregate'
    : delta > 0 ? 'close' : split ? 'core-edge-split' : 'fleet-repair';
  if (choice === 'fleet-repair' && !(row.mustFix as string[]).length) return;
  const facts = { round: f.round, counts, delta, added: current.length - repeated, repeated, closedShare, conflicting,
    security4, edges, candidate: choice === 'core-edge-split' && !security4, recell: choice === 'close' };
  return { choice, facts, rounds, current, field: f } as const;
}

type Act = Extract<RoundsLedgerRow, { kind: 'review-act' }>;
export interface DirectionPorts {
  post: PostPort;
  repair(pr: number, head: string): string;
  dead(job: string): Promise<boolean>;
  /** Does this head merge into its base now? null = could not be measured, and the PR waits as before. */
  merge?(head: string, base: string): MergeFact | null;
}

// One REVIEW-LOOP action over the fresh open-head snapshot. Re-read queued work on each tick,
// so a moved head, cleared verdict or human decision supersedes any outstanding request.
export async function directReviewRounds(root: string, prs: readonly OpenPrRecord[], now: Date, ports: DirectionPorts) {
  const p = loadReviewRoundsPolicy();
  if (!p.enabled || !existsSync(join(root, 'review-results'))) return 0;
  const by = p.notify.directionTo, at = now.toISOString();
  const names = new Map<number, string[]>();
  for (const name of readdirSync(join(root, 'review-results'))) {
    const n = Number(/^pr-(\d+)-[a-f0-9]{12}\.json$/iu.exec(name)?.[1]);
    if (n) names.set(n, [...names.get(n) ?? [], name]);
  }
  const pending = prs.flatMap(({ number: pr, headRefOid: head, baseRefName: base, files }) => {
    const canonical = `pr-${pr}-${head.slice(0, 12)}.json`;
    if (!names.get(pr)?.includes(canonical)) return [];
    const history = readPrReviewRows(pr, root, names.get(pr));
    const latest = history.at(-1);
    if (!history.some(r => r.file === canonical && r.head === head))
      return [{ pr, head, base, files, history: [] as SavedRow[], row: {} as Record<string, unknown> }];
    if (latest?.file !== canonical || !['fail', 'warn'].includes(String(latest.row.verdict).toLowerCase())) return [];
    return [{ pr, head, base, files, history, row: latest.row }];
  });
  const caps = loadActDoors(by, undefined, 'tc', pending.filter(x => String(x.row.verdict).toLowerCase() === 'fail').length);
  const active = new Set(pending.map(x => x.pr + '@' + x.head));
  const dead = new Set<string>();
  for (const r of readRoundsLedger(root, p)) {
    if (r.kind === 'review-act' && r.job && active.has(r.pr + '@' + r.head) && await ports.dead(r.job)) dead.add(r.job);
  }
  // Only a head this fact alone holds back is measured. One already directed keeps the fact its direction was made on.
  const known = readRoundsLedger(root, p), merges = new Map<number, MergeFact | null>(), waiting: { pr: number; head: string; base: string }[] = [];
  for (const { pr, head, base, files, history, row } of pending) {
    if (!base || !history.length || !unread((row.reviewRounds as ReviewRoundsField | undefined)?.merge) || !recommend(history, files, p, { mergeable: 'MERGEABLE' })) continue;
    const prior = directionRowOf(known, pr);
    if (prior?.head === head && typeof prior.facts?.conflicting === 'boolean') {
      merges.set(pr, { mergeable: prior.facts.conflicting ? p.conflictMergeable[0] : 'MERGEABLE' });
    } else waiting.push({ pr, head, base });
  }
  if (ports.merge && waiting.length) {
    // The one measured longest ago goes first, so heads that can never be measured do not hold back the rest.
    const file = join(root, dirname(p.ledger), 'merge-reads.json'), key = (w: { pr: number; head: string; base: string }) => `${w.pr}@${w.head}@${w.base}`;
    const last = lastReads(file), read = (w: { pr: number; head: string; base: string }) => last[key(w)] ?? 0;
    const turn = [...waiting].sort((x, y) => read(x) - read(y)).slice(0, p.mergeReadsPerTick);
    for (const w of turn) merges.set(w.pr, ports.merge(w.head, w.base));
    const next = Object.fromEntries(waiting.map(w => [key(w), turn.includes(w) ? +now : read(w)]));
    writeJsonAtomic(file, next);
  }
  return withReviewLoopStateLock(dirname(join(root, p.ledger)), () => {
    const ledger = readRoundsLedger(root, p), before = ledger.length;
    let repairs = 0;
    const put = (r: RoundsLedgerRow) => { appendRoundsLedger(root, p, r); ledger.push(r); };
    for (const { pr, head, files, history, row } of pending) {
      const prior = directionRowOf(ledger, pr);
      if (prior && prior.by !== by) continue;
      const round = (row.reviewRounds as ReviewRoundsField | undefined)?.round ?? history.length;
      if (String(row.verdict).toLowerCase() === 'warn' && !prior && row.modelVerdict !== 'fail') continue;
      const decision = history.length ? recommend(history, files, p, merges.get(pr)) : undefined;
      const send = (to: string, line: string, door: string) => ports.post(to, line, [door, pr, head].join('-'));
      if (!decision) {
        if (!directionRequiredRowOf(ledger, pr, head)) {
          let notified = false;
          try { send(by, `#${pr} direction-required at round ${round}. Check unreadable review facts.`, 'review-direction'); notified = true; } catch { /* retry */ }
          put({ kind: 'review-direction-required', pr, head, at, round, owner: by, notified });
        }
        continue;
      }
      const { choice, facts, rounds, current } = decision;
      const line = `#${pr}@${head.slice(0, 12)} r${round} ${facts.recell ? 'close + recell' : choice}, musts ${facts.counts.join(' → ')}, ${facts.repeated} repeated, core closed ${facts.closedShare}`;
      const act = (door: string, to: string, message: string, run: () => string | void) => {
        const last = ledger.filter((r): r is Act => r.kind === 'review-act' && r.pr === pr && r.head === head && r.door === door).at(-1);
        if (last?.state === 'sent') return true;
        const cap = caps.find(c => c.id === door)?.perHourMax ?? 0;
        const used = ledger.filter(r => Date.parse(r.at) > +now - 3_600_000 && (door === 'review-direction'
          ? r.kind === door && r.by === by : r.kind === 'review-act' && r.door === door && r.state === 'sent')).length;
        const base = { kind: 'review-act' as const, at, pr, head, door, to, line: message };
        const full = door === 'review-repair-request' && repairs >= p.repairsPerTick;
        let why = full ? 'next tick' : 'hourly cap';
        if (!full && (used < cap || door === 'review-stalled')) {
          try {
            const job = run();
            if (door === 'review-repair-request') repairs++;
            if (door !== 'review-direction') put({ ...base, state: 'sent', ...(job ? { job } : {}) });
            return true;
          } catch (error) { why = String(error); }
        }
        if (!last) put({ ...base, state: 'queued', line: message + ' — ' + why });
        return false;
      };
      const anchor = rounds.findIndex(r => ledger.some(d => d.kind === 'review-direction' && d.by === by && d.choice === choice && d.pr === pr && d.head === r.head));
      const stalled = choice === prior?.choice && anchor >= 0 && rounds.length - anchor > p.stallAfter && current.some(x =>
        rounds.slice(-p.stallAfter - 1).every(r => musts(r)?.some(y => sameDeltaWording(x, y))));
      const repair = ledger.filter((r): r is Act => r.kind === 'review-act' && r.pr === pr && r.head === head && !!r.job).at(-1);
      if (stalled || (repair?.job && dead.has(repair.job))) {
        const body = line + (stalled ? ' — same failure after direction' : ' — repair mission died');
        act('review-stalled', p.notify.stalledTo, body, () => send(p.notify.stalledTo, body, 'review-stalled'));
      }
      if (prior?.head === head && prior.choice !== choice) continue;
      if (prior?.head !== head) {
        if (prior && round < p.directionBy && !(choice === 'fleet-repair' && facts.repeated)) continue;
        if (!act('review-direction', by, line, () => {
          const d = directionRow({ pr, head, by, at, choice, reason: line }, p);
          if (typeof d === 'string' || d.kind !== 'review-direction') throw new Error(String(d));
          put({ ...d, facts });
        })) continue;
      }
      if (choice === 'fleet-repair' && !stalled) act('review-repair-request', by, line, () => ports.repair(pr, head));
      if (choice === 're-pregate' || choice === 'smart-merge' || choice === 'prerequisite') {
        const rx = p.prescriptions[choice], field = decision.field;
        const to = rx.actor === 'AUTHOR' ? field.owner || p.notify.fallbackTo : rx.actor;
        const task = rx.door.replaceAll('<pr>', String(pr)).replaceAll('<head>', head).replaceAll('<prereq>', field.hold?.unmet.join(', ') ?? '');
        const body = `${line} — ${task} within ${rx.dueMin} min. Verify ${rx.verify}`;
        act('review-course-prescribe', to, body, () => send(to, body, 'review-course-prescribe'));
      }
      if (facts.recell || choice === 'core-edge-split') {
        const brd = p.prerequisite.proposalActor;
        act('review-split-prescribe', brd, line, () => send(brd, line, 'review-split-prescribe'));
        const candidate = line + ' — waiver candidate for OP review only';
        if (facts.candidate) act('review-waiver-candidate', p.notify.candidateTo, candidate, () => send(p.notify.candidateTo, candidate, 'review-waiver-candidate'));
      }
    }
    return ledger.length - before;
  });
}
