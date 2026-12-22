import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { REVIEW_CAP_R5_LIMIT } from '../../../agent-substrate/review-cap-policy.js';
import { greenIntakeRoundCapRelease } from '../../../agent-substrate/self-review-cli.js';
import { liveReviewHoldFor } from '../../../cli/land-graph-cli.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { landGateWaiverFile } from '../../../kit/review-loop/land-gate-waiver.js';
import { opCoreWaiverFile } from '../../../land-graph/op-core-waiver.js';
import { LAND_REVIEW_HOLD_POLICY_FILE, loadReviewHoldPolicy } from '../../../land-graph/review-hold.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { liveGreenSource, type LivePaths } from '../../../land-graph/train/live.js';
import { fileQueueStore, parseQueue } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ROUND-CAP-IGNORES-OP-WAIVER-PROOF',
  title: 'A judged OP core waiver releases the train cap across a main merge only while the PR diff stands',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, String(ctx.seed));
    const repo = join(stateRoot, 'repo');
    const dir = join(stateRoot, 'review-results');
    for (const path of [repo, dir]) mkdirSync(path, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args],
      { cwd: repo, encoding: 'utf8' }).trim();
    const commit = (file: string, text: string) => {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), text);
      git('add', file);
      git('commit', '-qm', text);
      return git('rev-parse', 'HEAD');
    };
    git('init', '-q', '-b', 'main');
    commit('base', 'initial');
    git('checkout', '-qb', 'topic');
    // More distinct diffs than the cap, even when the merged head is already reviewed.
    const rounds = Array.from({ length: REVIEW_CAP_R5_LIMIT + 1 }, (_, i) => commit('src/auth/token.ts', 'revision' + i));
    const a = rounds.at(-1)!;
    git('checkout', '-q', 'main');
    git('update-ref', 'refs/remotes/origin/main', commit('base', 'upstream'));
    git('checkout', '-q', 'topic');
    git('merge', '-q', '--no-edit', 'main');
    const b = git('rev-parse', 'HEAD');
    const c = commit('src/auth/token.ts', 'changed');
    const paths: LivePaths = { repo, stateRoot, seatState: stateRoot, tools: repo, ledgerFile: join(stateRoot, 'train.jsonl'),
      landLock: join(stateRoot, 'land.lock'), predictorFile: join(stateRoot, 'predictor.json'), knowhowFile: join(stateRoot, 'knowhow.md') };
    const policy = loadReviewHoldPolicy();
    const model = resourceFacts().review.primary;
    const host = resourceFacts().hosts[0]?.host ?? String(ctx.seed);
    const gate = liveReviewHoldFor(stateRoot, stateRoot, repo);
    let saveLateFail: () => void;
    const cases = ['merge', 'exact', 'change', 'plain', 'security', 'late', 'unknown', 'held', 'newer', 'newer-invalid', 'race'];
    const prs = cases.map((kind, i) => {
      const number = 48597 + i;
      const head = kind === 'exact' || kind === 'race' ? a : kind === 'change' ? c : b;
      const text = 'Concurrent updates overwrite the queue';
      const security = kind === 'security' ? ['Access check missing'] : [];
      const mustFix = [text, ...security];
      const save = (name: string, data: object) => writeFileSync(join(dir, name), JSON.stringify({ pr: number, reviewed: true, ...data }));
      const at = (n: number) => new Date(Date.UTC(2026, 11, 20, 0, n)).toISOString();
      const fail = (h: string, time: number, unknown = kind === 'unknown') => save(`pr-${number}-${h.slice(0, 12)}.json`, {
        headCommit: h, model, verdict: 'fail', modelVerdict: 'fail', at: at(time), mustFix, shouldFix: [],
        securityFindings: security, findingsUnparsed: unknown,
        findings: mustFix.map(text => ({ text, class: 'core' })),
      });
      rounds.forEach((h, i) => fail(h, i));
      if (kind === 'race') saveLateFail = () => fail(head, rounds.length + 2, true);
      const stamp = (h: string, time: number, valid: boolean) => save(opCoreWaiverFile(number, h), {
        headCommit: h, verdict: 'pass', waiver: { scope: 'core-must', by: 'OP', approvedBy: policy.opCoreScope!.approvedByMarker,
          at: at(time), dispositions: valid ? mustFix.map((must, i) => ({
            finding: i + 1, must, disposition: 'op-decision-split', evidence: 'QUEUE-FOLLOW-UP',
          })) : [] },
      });
      if (kind === 'plain') save(landGateWaiverFile(number, head), { headCommit: head, verdict: 'pass', model, mustFix: [], waiver: { by: 'OP', mode: 'plain' } });
      else stamp(a, rounds.length + 1, kind !== 'newer-invalid');
      if (kind === 'late') fail(b, rounds.length + 2);
      if (kind.startsWith('newer')) stamp(b, rounds.length, kind === 'newer-invalid');
      return { number, head, title: kind, state: 'OPEN', draft: false, files: ['src/auth/token.ts'],
        labels: kind === 'held' ? [policy.heldLabels[0]!] : [] };
    });
    const get = (n: number) => prs.find(p => p.number === n)!;
    const source = liveGreenSource(paths, {
      listPrs: async () => prs, prNow: async n => get(n), heads: ns => new Map(ns.map(n => [n, get(n).head])), head: n => get(n).head,
      view: n => ({ ok: true, stdout: Buffer.from(JSON.stringify({ head: { sha: get(n).head }, state: 'open', draft: false })) }),
    }, { NODE_ENV: 'test', ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PREGATE_GREEN_DIR: join(stateRoot, 'green') });
    for (const { number: pr, head } of prs) {
      const r = { pr, head, host, status: 'LIGHT_PASS_NOT_FULL_GATE', security: { status: 'OK', candidates: [] } };
      writePregateReceipt(join(source.dir, `${pr}-${head.slice(0, 12)}-${host}`), r, r);
    }
    const file = join(stateRoot, 'lane.queue');
    writeFileSync(file, '');
    const queue = fileQueueStore(file);
    const rows: Record<string, unknown>[] = [];
    const intake = createGreenIntake({ ...source, queue: {
      ...queue,
      transact: update => queue.transact(before => {
        saveLateFail();
        return update(before);
      }),
    }, ledger: r => rows.push(r), ledgerFile: paths.ledgerFile },
      { cap: 3, windowMs: 3600000, tickMs: 1000 });
    // Exercise the one-reread policy branch without changing the shipped default.
    const fixture = join(stateRoot, 'review-hold.yaml');
    writeFileSync(fixture, readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8').replace(/^unknown_count_reread: \d+/m, 'unknown_count_reread: 1'));
    const previous = process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY;
    process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY = fixture;
    let facts, admissions;
    try {
      facts = await source.facts(prs.map(p => p.number));
      await intake.sweep();
      admissions = new Map(prs.map(p => [p.number, gate.admission(p, null, null)]));
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY;
      else process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY = previous;
    }
    const queued = parseQueue(queue.snapshot()).map(q => q.pr);
    const bad = [];
    for (const p of prs) {
      const admission = admissions.get(p.number)!;
      const f = facts.get(p.number)!;
      const release = greenIntakeRoundCapRelease(p.number, p.head, stateRoot, { opCoreWaiver: admission.admit ? admission.opCoreWaiver : undefined });
      const want = ['merge', 'exact', 'newer'].includes(p.title);
      const skip = rows.find(r => r.pr === p.number && r.event === 'train.green-intake-skip');
      const reason = ({ change: 'does not carry', security: 'security-post-fu', late: 'not before', unknown: 'unknown finding count',
        held: 'held', 'newer-invalid': 'dispositions' } as Record<string, string>)[p.title];
      const ok = admission.admit === want && f.roundCap === (!want && p.title !== 'race') && queued.includes(p.number) === want
        && release === (want ? 'op-core-waiver' : null) && (!reason || admission.why.includes(reason))
        && (p.title !== 'race' || (!admission.admit && admission.cls === 'review-required' && !f.reviewFail
          && skip?.why === 'round-cap' && String(skip.review).includes('op core waiver refused:')))
        && (p.title !== 'merge' || admission.carried?.fromHead === a)
        && (p.title !== 'plain' || skip?.why === 'review-fail')
        && (p.title !== 'security' || String(skip?.review).includes('op core waiver refused:'))
        && (p.title !== 'change' || (skip?.why === 'round-cap' && String(skip.review).includes('op core waiver refused:')));
      const result = { kind: p.title, ok, why: admission.why, capped: f.roundCap, queued: queued.includes(p.number), release, skip };
      ctx.recorder.event('land.round-cap', result);
      if (!ok) bad.push(result);
    }
    return bad.length ? { ok: false, reason: 'OP admission and train cap disagree', diff: JSON.stringify(bad) } : { ok: true };
  },
}];
