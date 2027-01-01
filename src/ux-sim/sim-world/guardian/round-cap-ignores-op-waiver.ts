// ROUND-CAP-IGNORES-OP-WAIVER — the green-intake train releases the review round cap for a valid OP core waiver.
// Drives the REAL green-intake sweep + live green source against fake review/receipt files in ctx.universeRoot.
// Done-when (literals, never read back from the product): a PR over the round cap that holds a valid OP core waiver on its
// exact head is queued and released as «op-core-waiver»; the same PR without a waiver stays capped and is skipped «review-fail» (its saved FAIL reviews still stand).
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { REVIEW_CAP_R5_LIMIT } from '../../../agent-substrate/review-cap-policy.js';
import { greenIntakeRoundCapRelease } from '../../../agent-substrate/self-review-cli.js';
import { liveReviewHoldFor } from '../../../cli/land-graph-cli.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { opCoreWaiverFile } from '../../../land-graph/op-core-waiver.js';
import { loadReviewHoldPolicy } from '../../../land-graph/review-hold.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { liveGreenSource, type LivePaths } from '../../../land-graph/train/live.js';
import { fileQueueStore, parseQueue } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ROUND-CAP-IGNORES-OP-WAIVER',
    title: 'Green-intake round-cap release honors a valid OP core waiver',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, String(ctx.seed));
      const previous = getElanousConfigDirOverride();
      const previousSource = getElanousConfigDirOverrideSource();
      setElanousConfigDir(stateRoot);
      try {
        const repo = join(stateRoot, 'repo');
        const dir = join(stateRoot, 'review-results');
        for (const path of [repo, dir]) mkdirSync(path, { recursive: true });
        const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args],
          { cwd: repo, encoding: 'utf8' }).trim();
        const commit = (file: string, text: string) => {
          writeFileSync(join(repo, file), text);
          git('add', file);
          git('commit', '-qm', text);
          return git('rev-parse', 'HEAD');
        };
        git('init', '-q', '-b', 'main');
        commit('base', 'initial');
        git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
        git('checkout', '-qb', 'topic');
        // Intake selects the review lane from the Git diff. Ordinary changes bypass the cap.
        const change = 'migrations/drop-column.ts';
        mkdirSync(join(repo, 'migrations'));
        // One more distinct reviewed diff than the cap allows.
        const rounds = Array.from({ length: REVIEW_CAP_R5_LIMIT + 1 }, (_, i) => commit(change, 'revision' + i));
        const head = rounds.at(-1)!;
        git('checkout', '-q', 'main');
        git('update-ref', 'refs/remotes/origin/main', commit('base', 'upstream'));
        git('checkout', '-q', 'topic');
        git('merge', '-q', '--no-edit', 'main');
        const merged = git('rev-parse', 'HEAD');
        const changed = commit(change, 'changed-after-waiver');
        const paths: LivePaths = { repo, stateRoot, seatState: stateRoot, tools: repo, ledgerFile: join(stateRoot, 'train.jsonl'),
          landLock: join(stateRoot, 'land.lock'), predictorFile: join(stateRoot, 'predictor.json'), knowhowFile: join(stateRoot, 'knowhow.md') };
        const policy = loadReviewHoldPolicy();
        const model = resourceFacts().review.primary;
        const host = resourceFacts().hosts[0]?.host ?? String(ctx.seed);
        const gate = liveReviewHoldFor(stateRoot, stateRoot, repo);
        const text = 'Concurrent updates overwrite the queue';
        const at = (n: number) => new Date(Date.UTC(2026, 11, 20, 0, n)).toISOString();
        // review-hold.ts selects a prior stamp only for the same PR-own diff; op-core-waiver.ts judges its PR identity.
        // self-review-cli.ts greenIntakeRoundCapRelease releases only the judged PR@head waiver.
        const kinds = ['waived', 'bare', 'carried', 'changed', 'other-pr'] as const;
        const prs = kinds.map((kind, i) => {
          const number = 48700 + i;
          const save = (name: string, data: object) => writeFileSync(join(dir, name), JSON.stringify({ pr: number, reviewed: true, ...data }));
          const fail = (h: string, n: number) => save(`pr-${number}-${h.slice(0, 12)}.json`, {
            headCommit: h, model, verdict: 'fail', modelVerdict: 'fail', at: at(n), mustFix: [text], shouldFix: [],
            securityFindings: [], findingsUnparsed: false, findings: [{ text, class: 'core' }],
          });
          rounds.forEach(fail);
          if (kind === 'changed') fail(changed, rounds.length);
          if (kind !== 'bare') {
            save(opCoreWaiverFile(number, head), {
              ...(kind === 'other-pr' ? { pr: number + 1000 } : {}),
              headCommit: head, verdict: 'pass', waiver: { scope: 'core-must', by: 'OP', approvedBy: policy.opCoreScope!.approvedByMarker,
                at: at(rounds.length + 1), dispositions: [{ finding: 1, must: text, disposition: 'op-decision-split', evidence: 'QUEUE-FOLLOW-UP' }] },
            });
          }
          const current = kind === 'carried' ? merged : kind === 'changed' ? changed : head;
          return { number, head: current, title: kind, state: 'OPEN', draft: false, files: [change], labels: [] as string[] };
        });
        const get = (n: number) => prs.find(p => p.number === n)!;
        const source = liveGreenSource(paths, {
          listPrs: async () => prs, prNow: async n => get(n), heads: ns => new Map(ns.map(n => [n, get(n).head])), head: n => get(n).head,
          view: n => ({ ok: true, stdout: Buffer.from(JSON.stringify({ head: { sha: get(n).head }, state: 'open', draft: false })) }),
        }, { NODE_ENV: 'test', ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PREGATE_GREEN_DIR: join(stateRoot, 'green') });
        for (const { number: pr, head: h } of prs) {
          const r = { pr, head: h, host, status: 'LIGHT_PASS_NOT_FULL_GATE', security: { status: 'OK', candidates: [] } };
          writePregateReceipt(join(source.dir, `${pr}-${h.slice(0, 12)}-${host}`), r, r);
        }
        const file = join(stateRoot, 'lane.queue');
        writeFileSync(file, '');
        const queue = fileQueueStore(file);
        const rows: Record<string, unknown>[] = [];
        const intake = createGreenIntake({ ...source, queue, ledger: r => rows.push(r), ledgerFile: paths.ledgerFile },
          { cap: 3, windowMs: 3600000, tickMs: 1000 });
        const facts = await source.facts(prs.map(p => p.number));
        await intake.sweep();
        const queued = parseQueue(queue.snapshot()).map(q => q.pr);
        const bad: Record<string, unknown>[] = [];
        for (const p of prs) {
          const admission = gate.admission(p, null, null);
          const release = greenIntakeRoundCapRelease(p.number, p.head, stateRoot, { opCoreWaiver: admission.admit ? admission.opCoreWaiver : undefined });
          const skip = rows.find(r => r.pr === p.number && r.event === 'train.green-intake-skip');
          const waived = p.title === 'waived' || p.title === 'carried';
          const result = { kind: p.title, capped: facts.get(p.number)?.roundCap, queued: queued.includes(p.number), release, skip: skip?.why ?? null };
          ctx.recorder.event('land.round-cap', result);
          const want = waived
            ? { capped: false, queued: true, release: 'op-core-waiver', skip: null }
            : { capped: true, queued: false, release: null, skip: 'review-fail' };
          if (JSON.stringify(result) !== JSON.stringify({ kind: p.title, ...want })) bad.push(result);
        }
        if (bad.length) {
          return simWorldFailure(JSON.stringify(bad), 'OP core waiver does not release the green-intake round cap');
        }
        return { ok: true };
      } finally {
        if (previous === undefined) resetElanousConfigDir();
        else setElanousConfigDir(previous, previousSource);
      }
    },
  },
];
