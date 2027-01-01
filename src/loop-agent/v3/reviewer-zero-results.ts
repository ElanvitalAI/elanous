import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileReviewLedgerStore } from '../../kit/stage-ledger/review.js';
import { failureReasonFromLog, withReviewLoopStateLock, type RunRow } from '../../kit/review-loop/index.js';

export interface ReviewerZeroRouting {
  readonly mix: Readonly<Record<string, number | undefined>>;
  readonly blocked: Readonly<Record<string, string | undefined>>;
}
type Episode = { since: string; status: 'open' | 'closed' | 'normal-stop'; reason: string };

/** Inspect the actual stage ledger. Unknown routing, unreadable evidence and failed delivery never count as zero. */
export function observeReviewerZeroResults(input: {
  stateRoot: string; home: string; now: Date; windowMin: number; routing: ReviewerZeroRouting;
  runs: readonly RunRow[]; workSubjects: ReadonlySet<string>; logTail: (path: string) => string;
  post: (key: string, message: string) => number | string | null | false;
}): string[] {
  if (!(input.windowMin > 0) || !Number.isFinite(input.windowMin)) return ['Reviewer zero-results unavailable: invalid policy window'];
  try {
    return withReviewLoopStateLock(input.home, () => {
      const store = fileReviewLedgerStore(input.stateRoot);
      return store.withLock(() => {
        const ledger = store.read();
        if (!ledger.ok) return [`Reviewer zero-results unavailable: ${ledger.error ?? 'ledger unreadable'}`];
        const path = join(input.home, 'reviewer-zero-results.json');
        let episodes: Record<string, Episode> = {};
        if (existsSync(path)) {
          const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid incident state');
          episodes = parsed as Record<string, Episode>;
          if (Object.values(episodes).some(e => !e || !Number.isFinite(Date.parse(e.since))
            || !['open', 'closed', 'normal-stop'].includes(e.status) || typeof e.reason !== 'string')) throw new Error('invalid incident state');
        }
        const facts: string[] = [];
        const now = input.now.getTime();
        for (const reviewer of new Set([...Object.keys(input.routing.mix), ...Object.keys(input.routing.blocked)])) {
          const weight = input.routing.mix[reviewer];
          if (weight !== undefined && (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0)) throw new Error(`invalid ${reviewer} weight`);
          const reviewerRows = ledger.rows.filter(r => r.meta?.reviewer === reviewer);
          if (reviewerRows.some(r => !Number.isFinite(Date.parse(r.at)))) throw new Error(`invalid ${reviewer} ledger time`);
          const rows = reviewerRows.filter(r => Date.parse(r.at) <= now);
          const results = rows.filter(r => r.phase === 'result' && r.meta?.reviewed === true);
          const latest = results.reduce((last, r) => Math.max(last, Date.parse(r.at)), -Infinity);
          const starts = rows.filter(r => r.phase === 'exec' && (r.meta?.state === 'assigned' || r.meta?.state === 'running') && Date.parse(r.at) > latest && input.workSubjects.has(r.subject));
          const prior = episodes[reviewer];
          const blocked = input.routing.blocked[reviewer];
          if (blocked !== undefined && (typeof blocked !== 'string' || !blocked.trim() || blocked.trim().toLowerCase() === 'unknown')) throw new Error(`invalid ${reviewer} block reason`);
          if (blocked) {
            facts.push(`${reviewer}: normal stop — ${blocked}`);
            episodes[reviewer] = { since: prior?.since ?? starts[0]?.at ?? input.now.toISOString(), status: 'normal-stop', reason: blocked };
            continue;
          }
          if (typeof weight !== 'number' || weight === 0) continue;
          if (prior?.status === 'open' && latest >= Date.parse(prior.since)) {
            episodes[reviewer] = { ...prior, status: 'closed', reason: 'review result recorded' };
            facts.push(`${reviewer}: zero-results incident closed — review result recorded`);
          }
          if (!starts.length) {
            continue;
          }
          const since = new Date(starts.reduce((first, r) => Math.min(first, Date.parse(r.at)), Infinity)).toISOString();
          if (now - Date.parse(since) < input.windowMin * 60_000) continue;
          if (prior?.status === 'open' && prior.since === since) continue;
          const counts = new Map<string, number>();
          for (const row of rows.filter(r => Date.parse(r.at) >= Date.parse(since))) {
            const reason = row.meta?.failureReason;
            if (typeof reason === 'string' && reason.trim()) {
              const line = reason.replace(/\s+/gu, ' ').trim().slice(0, 200);
              counts.set(line, (counts.get(line) ?? 0) + 1);
            }
          }
          let reason: string | undefined = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
          if (!reason) {
            const run = input.runs.find(r => r.reviewer === reviewer);
            if (run) reason = failureReasonFromLog(input.logTail(run.log)) ?? undefined;
          }
          reason ||= 'no recorded review result';
          const hours = (now - Date.parse(since)) / 3_600_000;
          const message = `Reviewer ${reviewer}: zero recorded review results for ${hours.toFixed(1)} hours; most frequent reason: ${reason}`;
          const posted = input.post(`reviewer-zero-results:${reviewer}:${since}`, message);
          if (posted === false) { facts.push(`${reviewer}: zero-results alert delivery failed`); continue; }
          episodes[reviewer] = { since, status: 'open', reason };
          facts.push(message);
        }
        const temp = `${path}.${process.pid}.tmp`;
        writeFileSync(temp, JSON.stringify(episodes));
        renameSync(temp, path);
        return facts;
      }, () => ['Reviewer zero-results unavailable: review ledger busy']);
    });
  } catch (error) {
    return [`Reviewer zero-results unavailable: ${error instanceof Error ? error.message : String(error)}`];
  }
}
