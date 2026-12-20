// REVIEW-NO-RUN-REASON-REQUIRED (0.4.12 P0): every reviewed:false result (door output · ledger row · train dispatch line ·
// loop settle) carries a non-empty failureReason; refusal kinds map to one (delta-diff-over-budget -> run --full);
// a schema check refuses any reviewed:false row without a non-empty failureReason.
import { fixtureSource } from '../../agent-substrate/self-review-cli-test-fixture.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderReview, type ReviewResult } from '../../agent-substrate/pr-reviewer.js';
import { reviewBrainRequest } from '../../agent-substrate/review-brain-placement.js';
import { REVIEW_CAP_R5_LIMIT } from '../../agent-substrate/review-cap-policy.js';
import { EX_TEMPFAIL, loadReviewPlacementPolicy, placeSelfReview, placementUnavailableResult } from '../../agent-substrate/review-placement.js';
import { runSelfReviewCliCommand, selfReviewJsonLine, type SelfReviewCliDeps, type SelfReviewCliOpts } from '../../agent-substrate/self-review-cli.js';
import { dispatchTrainReview } from '../../land-graph/train/review-dispatch.js';
import { failureReasonFromLog, refusalFromLog } from '../review-loop/index.js';
import { REVIEW_INTER_ROUND_POLICY_FILE } from '../review-loop/inter-round.js';
import { loadReviewMixPolicy, reviewerModel } from '../review-mix/index.js';
import {
  fileReviewLedgerStore,
  loadReviewStagePolicy,
  memoryReviewLedgerStore,
  projectReviewLedger,
  readLandReview,
  recordReviewResult,
  REVIEW_STAGE,
  reviewSubject,
  runSelfReviewThroughDoor,
  type ReviewIo,
} from './review.js';

const tempDirs: string[] = [];
const envBackup: Record<string, string | undefined> = {};

function setEnv(key: string, value: string | undefined): void {
  if (!(key in envBackup)) envBackup[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function disableDeltaFromR2(): void {
  const dir = makeTempDir('review-no-run-policy-');
  const file = join(dir, 'review-inter-round.yaml');
  writeFileSync(
    file,
    readFileSync(REVIEW_INTER_ROUND_POLICY_FILE, 'utf8').replace(/^delta_from_r2: (?:true|false)$/mu, 'delta_from_r2: false'),
    'utf8',
  );
  setEnv('ELANOUS_REVIEW_INTER_ROUND_POLICY', file);
}

afterEach(() => {
  for (const [k, v] of Object.entries(envBackup)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
    delete envBackup[k];
  }
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const T0 = new Date('2027-02-01T00:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const mixPolicy = loadReviewMixPolicy();
const POLICY_REVIEWER = 'terra' as const;
const POLICY_MODEL = reviewerModel(POLICY_REVIEWER, mixPolicy);

function makeCliDeps(head: string, opts: {
  compareDiff?: string;
  reviewResult?: ReviewResult;
  reviewError?: Error;
} = {}): SelfReviewCliDeps {
  const prViewPayload = JSON.stringify({
    title: 'Synthetic review PR',
    body: 'Synthetic body',
    headRefOid: head, isCrossRepository: false, ...fixtureSource,
    headRefName: 'feat/synthetic',
    baseRefName: 'main',
    baseRefOid: '0'.repeat(40),
    state: 'OPEN',
    mergeCommit: null,
  });
  return {
    gh(args) {
      if (args[0] === 'repo' && args[1] === 'view') {
        return { status: 0, stdout: 'owner/repo\n', stderr: '' };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return { status: 0, stdout: prViewPayload, stderr: '' };
      }
      if (args[0] === 'pr' && args[1] === 'diff') {
        return { status: 0, stdout: 'diff --git a/src/a.ts b/src/a.ts\n+export const x = 1;\n', stderr: '' };
      }
      if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) {
        if (args.includes('Accept: application/vnd.github.diff')) {
          return { status: 0, stdout: opts.compareDiff ?? 'diff --git a/src/a.ts b/src/a.ts\n+export const x = 1;\n', stderr: '' };
        }
        return { status: 0, stdout: JSON.stringify({ status: 'ahead', merge_base_commit: { sha: H1 } }), stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    git(args) {
      if (args[0] === 'ls-remote') return { status: 0, stdout: `${head}\trefs/heads/feat/synthetic\n`, stderr: '' };
      const revParseIdx = args.indexOf('rev-parse');
      if (revParseIdx >= 0) {
        const ref = args[revParseIdx + 2] ?? '';
        return { status: 0, stdout: ref.startsWith(H1) ? H1 : head, stderr: '' };
      }
      if (args[0] === 'rev-list' && args.includes('--merges')) return { status: 0, stdout: '', stderr: '' };
      if (args[0] === 'rev-list' && args.includes('--first-parent')) return { status: 0, stdout: `${head}\n${H1}\n`, stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected git' };
    },
    async reviewPullRequest() {
      if (opts.reviewError) throw opts.reviewError;
      return opts.reviewResult ?? { verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true };
    },
    renderReview,
    makeApiLlm: () => async () => '',
    makeAcpLlm: () => async () => '',
    registerSink: async () => {},
    log: () => {},
    info: () => {},
    error: () => {},
    print: () => {},
    now: () => T0.getTime(),
    envModel: () => undefined,
  };
}

describe('REVIEW-NO-RUN-REASON-REQUIRED', () => {
  test('delta-over-budget refusal produces non-empty failureReason with --full guidance across door, ledger, and train line', async () => {
    disableDeltaFromR2();
    const stateRoot = makeTempDir('review-no-run-delta-');
    setEnv('ELANOUS_STATE_DIR', stateRoot);
    const resultsDir = join(stateRoot, 'review-results');
    mkdirSync(resultsDir, { recursive: true });
    writeFileSync(join(resultsDir, `pr-43740-${H1.slice(0, 12)}.json`), JSON.stringify({
      pr: '43740', headCommit: H1, reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [],
      reviewInputChars: 3000, reviewDurationMs: 3000,
    }));

    const cliOpts: SelfReviewCliOpts = { model: POLICY_MODEL, reviewerMix: null, noContextPack: true, json: true };
    const outcome = await runSelfReviewCliCommand(['43740'], cliOpts, makeCliDeps(H2, { compareDiff: 'x'.repeat(25_000) }));
    const row = outcome.results[0] as Record<string, unknown>;
    expect(outcome.failed).toBe(1);
    expect(row.reviewed).toBe(false);
    expect(row.refusal).toBe('delta-base-invalid');
    expect(typeof row.failureReason).toBe('string');
    const reason = String(row.failureReason ?? '');
    expect(reason.trim().length).toBeGreaterThan(0);
    expect(reason).toContain('--full');
    expect(renderReview(row as unknown as ReviewResult)).not.toContain('사유 미상');
    expect(renderReview(row as unknown as ReviewResult)).toContain('--full');

    const extracted = failureReasonFromLog(JSON.stringify(row));
    expect(extracted).toBeTruthy();
    expect(extracted!).toContain('--full');

    const policy = loadReviewStagePolicy().policy!;
    const io: ReviewIo = { store: fileReviewLedgerStore(stateRoot), policy, pidAlive: () => true };
    expect(dispatchTrainReview(io, 43740, H2, at(0)).state).toBe('asked');
    const rec = recordReviewResult(io, {
      pr: 43740, head: H2, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: POLICY_REVIEWER,
      reviewed: false, verdict: null, failed: false, refused: 'delta-base-invalid:delta-diff-over-20562-chars',
      failureReason: extracted,
    }, at(1));
    expect(rec.ok).toBe(true);
    expect(rec.ok && rec.entry.reviewed).toBe(false);
    expect(rec.ok && rec.entry.failureReason).toContain('--full');

    const train = dispatchTrainReview(io, 43740, H2, at(2));
    expect(train.state).toBe('no-verdict');
    expect(train.line).toContain('--full');
    expect(train.line).not.toContain('no reason');
    expect(train.line).not.toContain('사유 미상');
  });

  test('waiver-needed, auth-expired, and placement-failed each record a named failureReason and surface it in the train line', async () => {
    const stateRoot = makeTempDir('review-no-run-four-');
    setEnv('ELANOUS_STATE_DIR', stateRoot);
    setEnv('ELANOUS_TRAFFIC_SIGNAL', join(stateRoot, 'traffic.json'));
    writeFileSync(join(stateRoot, 'traffic.json'), JSON.stringify({ reviewOverCapAllow: [] }), 'utf8');
    const resultsDir = join(stateRoot, 'review-results');
    mkdirSync(resultsDir, { recursive: true });
    for (let i = 0; i < REVIEW_CAP_R5_LIMIT; i++) {
      const priorHead = String(i + 3).repeat(40);
      writeFileSync(join(resultsDir, `pr-43741-${priorHead.slice(0, 12)}.json`), JSON.stringify({
        pr: '43741', headCommit: priorHead, reviewed: true, verdict: 'fail', mustFix: ['x'], shouldFix: [],
        reviewInputChars: 1200, reviewDurationMs: 1200,
      }));
    }

    const cliOpts: SelfReviewCliOpts = { model: POLICY_MODEL, reviewerMix: null, noContextPack: true, json: true };
    const waiverOut = await runSelfReviewCliCommand(['43741'], cliOpts, makeCliDeps(H2));
    const waiverRow = waiverOut.results[0] as Record<string, unknown>;
    expect(waiverRow.reviewed).toBe(false);
    expect(String(waiverRow.failureReason ?? '')).toContain('waiver-needed');

    const authOut = await runSelfReviewCliCommand(['43742'], cliOpts, makeCliDeps(H2, {
      reviewResult: { verdict: 'fail', mustFix: [], shouldFix: [], reviewed: false, failureReason: 'auth-expired: token expired' },
    }));
    const authRow = authOut.results[0] as Record<string, unknown>;
    expect(authRow.reviewed).toBe(false);
    expect(String(authRow.failureReason ?? '')).toContain('auth-expired');

    const selection = reviewBrainRequest(43743, {}, process.env);
    let placementFailureReason: string | undefined;
    const placementRc = await placeSelfReview({
      localHost: 'hq',
      reviewArgv: ['43743', '--json'],
      prArgs: ['43743'],
      env: process.env,
      policy: loadReviewPlacementPolicy(),
      ...(selection.brain ? { brain: selection.brain } : {}),
    }, {
      ssh: () => ({ rc: 255 }),
      localFiles: () => null,
      takeFiles: () => {},
      hosts: () => ({
        localCap: 0,
        hosts: [{ host: 'remote-a', cap: 2, load1: 0.2, ncpu: 8, inflight: 0 }],
      }),
      brainChoices: () => (host) => ({ ok: false, role: 'review', host, refused: 'not-signed-in', skipped: [], allOut: true }),
      overCapAllow: () => null,
      seedOutbox: () => null,
      mergeOutbox: async () => ({ appended: {}, jud: [] }),
      callId: () => 'sim-placement-fail',
      sleep: async () => false,
      now: () => T0.getTime(),
      log: () => {},
      fail: (reason) => { placementFailureReason = reason; },
    });
    expect(placementRc).toBe(EX_TEMPFAIL);
    expect(placementFailureReason).toBeTruthy();
    const placementRow = placementUnavailableResult(43743, placementFailureReason);
    const placementDoorLine = selfReviewJsonLine([placementRow]);
    expect(renderReview(placementRow as unknown as ReviewResult)).not.toContain('사유 미상');
    expect(renderReview(placementRow as unknown as ReviewResult)).toContain('not-signed-in');
    expect(placementUnavailableResult(43743, undefined).failureReason).toBe('review-placement-unavailable');
    expect(placementUnavailableResult(43743, '   ').failureReason).toBe('review-placement-unavailable');
    const placementRefusal = refusalFromLog(placementDoorLine);
    expect(placementRefusal).toBe('review-placement-unavailable');

    const policy = loadReviewStagePolicy().policy!;
    // The CLI can already have recorded refusals. Exercise the train's first request on a fresh ledger.
    const io: ReviewIo = { store: fileReviewLedgerStore(join(stateRoot, 'train')), policy, pidAlive: () => true };

    const cases: Array<{ pr: number; head: string; reason: string; expectedToken: string; refused?: string }> = [
      { pr: 43741, head: H2, reason: failureReasonFromLog(selfReviewJsonLine([waiverRow]))!, expectedToken: 'waiver-needed', refused: 'waiver-needed' },
      { pr: 43742, head: H2, reason: failureReasonFromLog(selfReviewJsonLine([authRow]))!, expectedToken: 'auth-expired' },
      { pr: 43743, head: H2, reason: failureReasonFromLog(placementDoorLine)!, expectedToken: 'not-signed-in', refused: placementRefusal! },
    ];

    for (const c of cases) {
      expect(dispatchTrainReview(io, c.pr, c.head, at(0)).state).toBe('asked');
      const rec = recordReviewResult(io, {
        pr: c.pr, head: c.head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: POLICY_REVIEWER,
        reviewed: false, verdict: null, failed: !c.refused, ...(c.refused ? { refused: c.refused } : {}),
        failureReason: c.reason,
      }, at(1));
      expect(rec.ok).toBe(true);
      expect(rec.ok && rec.entry.reviewed).toBe(false);
      expect(rec.ok && rec.entry.failureReason).toContain(c.expectedToken);

      const train = dispatchTrainReview(io, c.pr, c.head, at(2));
      expect(train.state).toBe('no-verdict');
      expect(train.line).toContain(c.expectedToken);
      expect(train.line).not.toContain('no reason');
    }
  });

  test('ledger writer refuses reviewed:false rows without a non-empty failureReason (file store, memory store, door)', async () => {
    const stateRoot = makeTempDir('review-no-run-schema-');
    const policy = loadReviewStagePolicy().policy!;
    const fileIo: ReviewIo = { store: fileReviewLedgerStore(stateRoot), policy, pidAlive: () => true };
    const memStore = memoryReviewLedgerStore();
    const memIo: ReviewIo = { store: memStore, policy, pidAlive: () => true };

    for (const badReason of [undefined, null, '', '   '] as const) {
      const rFile = recordReviewResult(fileIo, {
        pr: 43750, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: POLICY_REVIEWER,
        reviewed: false, verdict: null, failed: true,
        ...(badReason !== undefined ? { failureReason: badReason } : {}),
      }, at(0));
      expect(rFile.ok).toBe(false);

      const rMem = recordReviewResult(memIo, {
        pr: 43750, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: POLICY_REVIEWER,
        reviewed: false, verdict: null, failed: true,
        ...(badReason !== undefined ? { failureReason: badReason } : {}),
      }, at(0));
      expect(rMem.ok).toBe(false);
    }

    expect(fileIo.store.read().rows).toHaveLength(0);
    expect(memStore.rows).toHaveLength(0);

    // Direct store.append bypass attempt without failureReason is also refused
    const rawRow = {
      stage: REVIEW_STAGE,
      id: 'review-20270201-raw',
      phase: 'result' as const,
      at: at(0).toISOString(),
      actor: 'REVIEW-LOOP',
      reason: 'raw-append',
      path: 'review-loop',
      subject: reviewSubject(43750, H1),
      meta: { state: 'result', via: 'review-loop', pr: 43750, head: H1, reviewed: false, verdict: null },
    };
    expect(fileIo.store.append(rawRow).ok).toBe(false);
    expect(memStore.append(rawRow).ok).toBe(false);

    // Door refuses work() returning reviewed:false without failureReason
    const doorRes = await runSelfReviewThroughDoor(
      memIo,
      { acquire: () => ({ status: 'acquired', token: 'tok-1' }), release: () => {} },
      { pr: 43751, head: H1, actor: 'SELF-REVIEW', reviewer: POLICY_REVIEWER, engine: 'api', model: POLICY_MODEL },
      async () => ({ reviewed: false, verdict: null }),
      () => at(1),
    );
    expect(doorRes.ok).toBe(false);
  });

  test('preservation (E1): reviewed:true rows without failureReason continue to record and project identically to main', () => {
    const stateRoot = makeTempDir('review-no-run-preserve-');
    const policy = loadReviewStagePolicy().policy!;
    const io: ReviewIo = { store: fileReviewLedgerStore(stateRoot), policy, pidAlive: () => true };

    const rec = recordReviewResult(io, {
      pr: 43760, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: POLICY_REVIEWER, model: POLICY_MODEL,
      reviewed: true, verdict: 'pass', securityFindings: [],
    }, at(0));
    expect(rec.ok).toBe(true);
    expect(rec.ok && rec.entry.reviewed).toBe(true);
    expect(rec.ok && rec.entry.failureReason).toBeNull();

    const proj = projectReviewLedger(io.store.read().rows);
    expect(readLandReview(proj, 43760, H1)).toEqual({ verdict: 'pass', securityFindings: [] });
  });
});
