// GREEN-INTAKE-NO-STALE-OVERWRITE — green-intake keeps a newer head·p0 row instead of overwriting it with an older head·p1 receipt.
// run() drives createGreenIntake (the real sweep) against a fake git repo and receipt dir in ctx.universeRoot.
import { spawnSync } from 'node:child_process';
import { mkdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { greenIntakeCommitTimes } from '../../../land-graph/train/live.js';
import type { SimWorldScenario } from '../types.js';

const PR = 46426;
const AT = Date.parse('2026-12-10T00:00:00Z');
const LIMITS = { cap: 2, tickMs: 1000, windowMs: 86_400_000 };

function git(repo: string, args: string[], env?: Record<string, string>): string {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} — ${r.stderr}`);
  return r.stdout.trim();
}

function commitAt(repo: string, message: string, when: string): string {
  git(repo, ['commit', '--allow-empty', '-q', '-m', message], {
    GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.com',
    GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.com',
    GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when,
  });
  return git(repo, ['rev-parse', 'HEAD']);
}

function putReceipt(dir: string, pr: number, head: string, stamp: number, suffix: string): string {
  const name = `${pr}-${head.slice(0, 12)}-${suffix}`;
  writePregateReceipt(join(dir, name), { pr, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
  utimesSync(join(dir, name, 'receipt.json'), stamp / 1000, stamp / 1000);
  return name;
}

type Open = { head: string; state: string; draft: boolean; roundCap: boolean };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GREEN-INTAKE-NO-STALE-OVERWRITE',
    title: 'green-intake keeps a newer head p0 row instead of overwriting it with an older head p1 receipt',
    async run(ctx) {
      const root = ctx.universeRoot;
      const repo = join(root, 'repo');
      const dir = join(root, 'GREEN');
      mkdirSync(repo, { recursive: true });
      git(repo, ['init', '-q']);
      const h1 = commitAt(repo, 'H1', '2026-12-01T00:00:00Z');
      const h2 = commitAt(repo, 'H2', '2026-12-02T00:00:00Z');
      const h3 = commitAt(repo, 'H3', '2026-12-03T00:00:00Z');
      git(repo, ['update-ref', `refs/land-train/pr-${PR}`, h2]);
      const queue = fileQueueStore(join(root, 'hq-lane.queue'));
      const kept = `${PR}|p0 green-intake head=${h2.slice(0, 12)} receipt=${PR}-${h2.slice(0, 12)}-op`;
      queue.transact(() => `${kept}\n`);
      putReceipt(dir, PR, h1, AT - 60_000, 'stale');
      // r1 core 1: GitHub facts and the live recheck lag at H1 (the receipt head), so decideGreenIntake admits the receipt —
      // only the git recency compare can keep the p0/H2 row (the old scene set facts to H2 and the stale-head skip did the work).
      const facts = new Map<number, Open>([[PR, { head: h1, state: 'OPEN', draft: false, roundCap: false }]]);
      const rows: Record<string, unknown>[] = [];
      const intake = createGreenIntake({
        dir, queue, ledger: row => rows.push(row), ledgerFile: join(root, 'train.jsonl'), now: () => AT,
        facts: async () => facts, readCurrent: () => facts.get(PR),
        commitTimes: shas => greenIntakeCommitTimes(repo, shas, 30_000),
      }, LIMITS);

      // C1 · U1 stale: the p0/H2 row is not replaced by the older head H1 receipt — one stale-overwrite skip row says why.
      await intake.sweep();
      const afterStale = queue.snapshot().trim();
      const staleSkip = rows.some(row => row.event === 'train.green-intake-skip' && row.pr === PR && row.why === 'stale-overwrite');
      const c1 = afterStale === kept && staleSkip;
      ctx.recorder.event('green-intake.c1', { afterStale, kept, staleSkip });

      // U1 fresh: a receipt for the newer head H3 refreshes the row and keeps p0.
      facts.set(PR, { head: h3, state: 'OPEN', draft: false, roundCap: false });
      git(repo, ['update-ref', `refs/land-train/pr-${PR}`, h3]);
      const fresh = putReceipt(dir, PR, h3, AT - 1000, 'fresh');
      const refreshed = `${PR}|p0 green-intake head=${h3.slice(0, 12)} receipt=${fresh}`;
      await intake.sweep();
      const afterFresh = queue.snapshot().trim();
      const u1 = afterFresh === refreshed;
      ctx.recorder.event('green-intake.u1', { afterFresh, refreshed });

      // r1 core 2 · cold start: the PR ref already moved H2 → H3 before this process began, so no ref names the 12-char H2 token.
      // The token resolves against the local objects and the H3 receipt refreshes the row (it used to be retired as stale-overwrite).
      queue.transact(() => `${kept}\n`);
      const coldRows: Record<string, unknown>[] = [];
      await createGreenIntake({
        dir, queue, ledger: row => coldRows.push(row), ledgerFile: join(root, 'train-cold.jsonl'), now: () => AT,
        facts: async () => facts, readCurrent: () => facts.get(PR),
        commitTimes: shas => greenIntakeCommitTimes(repo, shas, 30_000),
      }, LIMITS).sweep();
      const afterCold = queue.snapshot().trim();
      const c2 = afterCold === refreshed;
      ctx.recorder.event('green-intake.c2', { afterCold, refreshed });

      // r1 core 3 · failed read: facts lag at H1 again and the head-time read throws, then returns empty — the p0/H3 row stays and
      // the H1 receipt is retried (not retired); once git answers, it is skipped as a proven stale-overwrite.
      facts.set(PR, { head: h1, state: 'OPEN', draft: false, roundCap: false });
      const failRows: Record<string, unknown>[] = [];
      let mode: 'throw' | 'empty' | 'git' = 'throw';
      const failing = createGreenIntake({
        dir, queue, ledger: row => failRows.push(row), ledgerFile: join(root, 'train-fail.jsonl'), now: () => AT,
        facts: async () => facts, readCurrent: () => facts.get(PR),
        commitTimes: shas => {
          if (mode === 'throw') throw new Error('git cat-file timed out');
          return mode === 'empty' ? new Map() : greenIntakeCommitTimes(repo, shas, 30_000);
        },
      }, LIMITS);
      await failing.sweep();
      mode = 'empty';
      await failing.sweep();
      const keptOnFailure = queue.snapshot().trim() === refreshed;
      const retried = failRows.filter(row => row.event === 'train.green-intake-skip' && row.why === 'stale-overwrite-unmeasured').length === 2;
      mode = 'git';
      await failing.sweep();
      const provenAfter = queue.snapshot().trim() === refreshed
        && failRows.some(row => row.event === 'train.green-intake-skip' && row.why === 'stale-overwrite')
        && !failRows.some(row => row.event === 'train.green-intake');
      const c3 = keptOnFailure && retried && provenAfter;
      ctx.recorder.event('green-intake.c3', { keptOnFailure, retried, provenAfter });

      // E1: a PR absent from the queue is added as p1; the p0 row is not downgraded; a closed PR's line is not rewritten.
      const absentHead = 'ab'.repeat(20);
      const absentReceipt = putReceipt(dir, 2, absentHead, AT - 500, 'new');
      const absentLine = `2|p1 green-intake head=${absentHead.slice(0, 12)} receipt=${absentReceipt}`;
      queue.transact(before => `${before.trimEnd()}\n3|p1 green-intake head=${h1.slice(0, 12)} receipt=3-${h1.slice(0, 12)}-closed\n`);
      const closedBefore = `3|p1 green-intake head=${h1.slice(0, 12)} receipt=3-${h1.slice(0, 12)}-closed`;
      const open = new Map<number, Open>([
        [PR, { head: h3, state: 'OPEN', draft: false, roundCap: false }],
        [2, { head: absentHead, state: 'OPEN', draft: false, roundCap: false }],
        [3, { head: h1, state: 'CLOSED', draft: false, roundCap: false }],
      ]);
      await createGreenIntake({
        dir, queue, ledger: row => rows.push(row), ledgerFile: join(root, 'train.jsonl'), now: () => AT,
        facts: async () => open, readCurrent: pr => open.get(pr),
        commitTimes: shas => greenIntakeCommitTimes(repo, shas, 30_000),
      }, LIMITS).sweep();
      const afterEdges = queue.snapshot();
      const added = afterEdges.includes(absentLine);
      const notDowngraded = afterEdges.includes(refreshed);
      const closedUnchanged = afterEdges.includes(closedBefore);
      const noStaleWrite = !rows.some(row => row.event === 'train.green-intake' && row.receipt === `${PR}-${h1.slice(0, 12)}-stale`);
      ctx.recorder.event('green-intake.e1', { added, notDowngraded, closedUnchanged, noStaleWrite });

      const ok = c1 && u1 && c2 && c3 && added && notDowngraded && closedUnchanged && noStaleWrite;
      if (!ok) {
        return { ok: false, reason: 'stale overwrite or a lost refresh', diff: JSON.stringify({ c1, u1, c2, c3, added, notDowngraded, closedUnchanged, noStaleWrite, afterStale, afterFresh, afterCold, afterEdges }) };
      }
      return { ok: true };
    },
  },
];
