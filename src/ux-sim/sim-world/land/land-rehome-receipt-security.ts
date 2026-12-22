// LAND-REHOME-RECEIPT-SECURITY — rehomed same-head pregate receipts retain security block and security-4 car boards train after terra WARN
// Done when: A rehomed same-head receipt carries a security block.
// Done when: On a simulation of PR #42863 from an unavailable origin host, train review reads the terra WARN and boards the security-4 car.
// Done when: Admission and receipt selection handle a rehomed receipt alongside an original receipt marked REVIEW_REQUIRED.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  landReceiptReviewDir, pickSameHeadReceipt, readFocused, readLandGreenReceipt, readTerraReview,
} from '../../../cli/land-graph-cli.js';
import { fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { findSameHeadPregateReceipt, indexPregateReceiptDirs, writePregateReceipt } from '../../../kit/receipt/index.js';
import { acceptReviewRecord } from '../../../kit/resource-facts/index.js';
import { decide } from '../../../land-graph/land-graph.js';
import { rehomeOne } from '../../../land-graph/receipt-rehome.js';
import { createLiveReviewHold, loadReviewHoldPolicy, verifyReceiptSecurity } from '../../../land-graph/review-hold.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

const repoRoot = resolve(import.meta.dir, '../../../..');
// CROWN-ABSENCE-DELEGATION-1215: the scene reads the admission on the wall clock with the 11-03 absence row expired (every PR needs a
// clearing review before its WARN) — pin that row, so a live absence window on file (대표 12-15 renewal) never flips it.
const EXPIRED_ABSENCE = { id: 'crown-1103-0200-absence', grantedAt: '2026-11-03T02:00:00+09:00', expiresAt: '2026-12-12T06:20:00+09:00' };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-REHOME-RECEIPT-SECURITY',
    title: 'rehomed same-head pregate receipts retain security block and security-4 car boards train after terra WARN',
    async run(ctx) {
      const root = ctx.universeRoot;
      const pr = 42863;
      const head = `${Math.abs(ctx.seed).toString(16).padStart(8, '0')}${'42863a'.repeat(6)}`.slice(0, 40);
      const originHost = 'sim-origin-hq';
      const rehomeHost = 'sim-rehome-worker';
      const status = 'LIGHT_PASS_NOT_FULL_GATE';
      // Security-4 path from graphs/policies/security4-paths.yaml (`^src/auth/`).
      const security4Files = ['src/auth/token.ts'];
      const prInfo = { number: pr, head, title: 'sim #42863 rehomed security-4 receipt', files: security4Files };

      const stateRoot = join(root, 'state');
      const seatState = join(root, 'seat-state');
      const configRoot = join(root, 'config');
      const reviewDir = join(configRoot, 'review-results');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(reviewDir, { recursive: true });

      // 1. Original receipt from the unavailable origin host, marked REVIEW_REQUIRED.
      const originalDir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-${originHost}`);
      const originalPayload = {
        pr,
        head,
        host: originHost,
        mode: 'light',
        mergedOk: true,
        status,
        grade: 'L2',
        focused: ['test/auth.test.ts'],
        rawDir: '/tmp/unavailable-origin-raw',
        steps: [{ name: 'focused', exit: 0 }],
        rawSha256: { 'focused.raw': createHash('sha256').update(' 4 pass\n 0 fail\n', 'utf8').digest('hex') },
        security: { status: 'REVIEW_REQUIRED', candidates: [{ category: 'auth', path: 'src/auth/token.ts' }] },
      };
      writePregateReceipt(originalDir, originalPayload, {
        pr,
        head,
        host: originHost,
        mode: 'light',
        status,
        grade: 'L2',
        stages: ['focused:0'],
      });

      // 2. Request and execute rehome on an available worker via the real gate-desk light runner.
      const rehomeRequests: Array<{ pr: number; head: string; why: string }> = [];
      const rehomeReq = rehomeOne({
        perTickMax: 1,
        stranded: () => ({ stranded: true, why: `host-unavailable ${originHost}` }),
        open: () => null,
        submit: (number, sha, why) => {
          rehomeRequests.push({ pr: number, head: sha, why });
          return { key: `pregate-light-${number}`, reused: false, terminal: false, status: 'queued' };
        },
        collect: () => [],
      }, pr, head, 0, 'focused-unreadable');

      const kinds = parseJobKinds(readFileSync(join(repoRoot, 'graphs/policies/job-kinds.yaml'), 'utf8'));
      const store = fileDeskStore(join(stateRoot, 'gate-desk'), () => 1_700_000_000_000);
      const job = submit(store, kinds, {
        kind: 'pregate-light',
        by: 'land-graph-rehome',
        params: { pr: String(pr), head },
      }, 1_700_000_000_000).job;

      const jobResult = runPregateLightJob({ ...job, host: rehomeHost }, {
        stateRoot,
        seatState,
        timeoutMs: 60_000,
        now: () => 1_700_000_000_000,
        ensureCommit: () => ({ ok: true }),
        runRemote: () => ({
          kind: 'done',
          rc: 0,
          stderr: '',
          stdout: [
            '__GATE_DESK_PREGATE_BEGIN__',
            JSON.stringify({
              head,
              grade: 'L2',
              focused: ['test/auth.test.ts'],
              steps: [{ name: 'focused', exit: 0 }],
              focusedRaw: ' 4 pass\n 0 fail\n',
              failure: null,
            }),
            '__GATE_DESK_PREGATE_END__',
          ].join('\n'),
        }),
      });

      const rehomedReceipt = findSameHeadPregateReceipt(seatState, pr, head);
      const rehomedDir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-${rehomeHost}`);
      const rehomedRawJson = JSON.parse(readFileSync(join(rehomedDir, 'receipt.json'), 'utf8')) as {
        security?: unknown;
      };
      const rehomedVerification = verifyReceiptSecurity(rehomedDir, pr);

      const securityBlockRetained = rehomeReq.action === 'requested'
        && rehomeRequests.length === 1
        && 'rc' in jobResult && jobResult.rc === 0
        && rehomedReceipt !== null
        && JSON.stringify(rehomedRawJson.security) === JSON.stringify({ status: 'REVIEW_REQUIRED', candidates: [], scanned: false })
        && rehomedVerification.kind === 'local'
        && rehomedVerification.head === head
        && rehomedVerification.security.status === 'REVIEW_REQUIRED'
        && rehomedVerification.security.scanned === false;

      ctx.recorder.event('done-when', {
        id: 'rehomed-security-block',
        pass: securityBlockRetained,
        rehomeAction: rehomeReq.action,
        security: rehomedRawJson.security,
        verificationKind: rehomedVerification.kind,
      });
      if (!securityBlockRetained) {
        return {
          ok: false,
          reason: 'rehomed receipt dropped security block or failed digest verification',
          diff: `expected local REVIEW_REQUIRED scanned=false; observed ${JSON.stringify({ jobResult, security: rehomedRawJson.security, rehomedVerification })}`,
        };
      }

      // 3. Receipt selection alongside original REVIEW_REQUIRED receipt picks the readable rehomed receipt.
      const greenDirs = indexPregateReceiptDirs(seatState, 'PREGATE-GREEN').get(pr) ?? [];
      const selectedReceipts = greenDirs
        .map((dir) => readLandGreenReceipt(dir, pr, head, () => null))
        .filter((r): r is NonNullable<typeof r> => r !== null);
      const remoteUnavailable = (host: string) => host === originHost
        ? { ok: false, stdout: '', missing: false, skipped: `host-unavailable ${originHost}` }
        : { ok: false, stdout: '', missing: true };
      const picked = pickSameHeadReceipt(
        selectedReceipts,
        (r) => r.dir === rehomedDir,
        (r) => readFocused(r, remoteUnavailable),
      );
      const reviewDirSelected = landReceiptReviewDir(pr, head, picked ?? null, greenDirs);

      const admission = createLiveReviewHold({
        stateRoot,
        configRoot,
        accept: (r) => acceptReviewRecord(r).ok,
        carries: () => ({ same: false, unmeasured: false, reason: 'same head only' }),
        fetchReceiptSource: () => null,
        policy: () => ({ ...loadReviewHoldPolicy(), absenceDelegation: EXPIRED_ABSENCE }),
      });

      const originalBeforeWarn = admission.admission(prInfo, originalDir, null);
      const rehomedBeforeWarn = admission.admission(prInfo, reviewDirSelected, null);
      const decideBeforeWarn = decide({
        pr: { ...prInfo, state: 'OPEN', base: 'main', headRef: 'sim-42863', draft: false, author: 'OP' },
        receipt: picked ?? null,
        olderReceiptHead: null,
        focused: { pass: 4, fail: 0 },
        hold: null,
        security: [],
        landedBefore: false,
        terra: readTerraReview(reviewDir, pr, head),
        reviewHold: rehomedBeforeWarn,
      });

      const preReviewHoldCorrect = greenDirs.length === 2
        && picked?.dir === rehomedDir
        && reviewDirSelected === rehomedDir
        && !originalBeforeWarn.admit && originalBeforeWarn.cls === 'review-required'
        && !rehomedBeforeWarn.admit && rehomedBeforeWarn.cls === 'review-required'
        && decideBeforeWarn.action === 'wait' && decideBeforeWarn.cls === 'review-required';

      ctx.recorder.event('done-when', {
        id: 'original-and-rehomed-review-required',
        pass: preReviewHoldCorrect,
        greenDirsCount: greenDirs.length,
        pickedDir: picked?.dir,
        originalCls: originalBeforeWarn.admit ? 'admit' : originalBeforeWarn.cls,
        rehomedCls: rehomedBeforeWarn.admit ? 'admit' : rehomedBeforeWarn.cls,
        decideBeforeWarn: decideBeforeWarn.cls,
      });
      if (!preReviewHoldCorrect) {
        return {
          ok: false,
          reason: 'fail-closed admission mishandled original or rehomed receipt before review',
          diff: `expected cls=review-required on both receipts and wait; observed ${JSON.stringify({ picked: picked?.dir, originalBeforeWarn, rehomedBeforeWarn, decideBeforeWarn })}`,
        };
      }

      // 4. Train intake -> verifyReceipt -> review writes & reads terra WARN -> security-4 car boards and lands.
      const ledgerEvents: Array<Record<string, unknown>> = [];
      const observed: {
        verifies: Array<{ reviewRequired: boolean } | { why: string }>;
        review: { verdict: string; securityFindings: string[] } | null;
      } = { verifies: [], review: null };
      const landedPrs: number[] = [];

      const ports: TrainPorts = {
        now: () => 1_700_000_001_000,
        ledger: (row) => ledgerEvents.push(row as Record<string, unknown>),
        main: async () => '0'.repeat(40),
        verifyReceipt: async (car) => {
          const rh = admission.admission({ number: car.pr, head: car.head, title: prInfo.title, files: car.files ?? [] }, car.receipt, null);
          const out: { reviewRequired: boolean } | { why: string } = rh.admit
            ? { reviewRequired: false }
            : rh.cls === 'review-required'
              ? { reviewRequired: true }
              : { why: rh.why };
          observed.verifies.push(out);
          return out;
        },
        securityRequired: (car) => car.reviewRequired === true,
        review: async (car) => {
          writeFileSync(join(reviewDir, `pr-${car.pr}-${car.head.slice(0, 12)}.json`), JSON.stringify({
            model: 'terra',
            respondedModel: 'terra',
            verdict: 'WARN',
            reviewed: true,
            headCommit: car.head,
            findings: [],
            securityFindings: [],
          }));
          const terra = readTerraReview(reviewDir, car.pr, car.head);
          const rh = admission.admission({ number: car.pr, head: car.head, title: prInfo.title, files: car.files ?? [] }, car.receipt, null);
          const securityFindings = terra?.securityFindings.filter(Boolean) ?? [];
          const findings = terra?.mustFix ?? [];
          if (rh.admit) {
            observed.review = { verdict: 'PASS', securityFindings };
            return { verdict: 'PASS', securityFindings, findings };
          }
          observed.review = { verdict: 'none', securityFindings };
          return { verdict: 'none', securityFindings, findings: [rh.why] };
        },
        build: async (_base, cars) => ({ commit: '1'.repeat(40), merged: [...cars], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'simulated train check green' }),
        land: async (car) => {
          landedPrs.push(car.pr);
          return { landed: true, detail: 'simulated land', mergeSha: '2'.repeat(40) };
        },
      };

      const trainOut = await runLandTrain(
        [{ pr, head, receipt: rehomedDir, files: security4Files, changedLines: 12, priorRefusals: 0, reviewRequired: true }],
        ports,
        parseLandTrainPolicy(loadLandTrainPolicyFile()),
        { root: join(root, 'train-graph') },
      );

      const terraAfter = readTerraReview(reviewDir, pr, head);
      const rehomedAfterWarn = admission.admission(prInfo, rehomedDir, null);
      const decideAfterWarn = decide({
        pr: { ...prInfo, state: 'OPEN', base: 'main', headRef: 'sim-42863', draft: false, author: 'OP' },
        receipt: picked ?? null,
        olderReceiptHead: null,
        focused: { pass: 4, fail: 0 },
        hold: null,
        security: [],
        landedBefore: false,
        terra: terraAfter,
        reviewHold: rehomedAfterWarn,
      });

      const firstVerify = observed.verifies[0] ?? null;
      const lastVerify = observed.verifies.at(-1) ?? null;
      const trainBoardedAndLanded = firstVerify !== null
        && 'reviewRequired' in firstVerify
        && firstVerify.reviewRequired === true
        && lastVerify !== null
        && 'reviewRequired' in lastVerify
        && lastVerify.reviewRequired === false
        && terraAfter?.verdict === 'WARN'
        && terraAfter.securityFindings.length === 0
        && rehomedAfterWarn.admit === true
        && rehomedAfterWarn.via === 'clear'
        && observed.review !== null
        && observed.review.verdict === 'PASS'
        && trainOut.status === 'done'
        && landedPrs.join(',') === '42863'
        && trainOut.sentBack.length === 0
        && decideAfterWarn.action === 'land';

      ctx.recorder.event('done-when', {
        id: 'train-review-reads-terra-warn-and-boards',
        pass: trainBoardedAndLanded,
        verifyResult: firstVerify,
        verifyResults: observed.verifies,
        terraVerdict: terraAfter?.verdict ?? null,
        rehomedAfterWarn: rehomedAfterWarn.admit ? rehomedAfterWarn.via : rehomedAfterWarn.cls,
        trainStatus: trainOut.status,
        landedPrs,
        decideAction: decideAfterWarn.action,
      });
      if (!trainBoardedAndLanded) {
        return {
          ok: false,
          reason: 'security-4 car with rehomed receipt did not board after terra WARN',
          diff: `expected pr 42863 to pass train review on terra WARN and land; observed ${JSON.stringify({ verifyResults: observed.verifies, terraAfter, rehomedAfterWarn, reviewResult: observed.review, trainStatus: trainOut.status, landedPrs, sentBack: trainOut.sentBack, decideAfterWarn })}`,
        };
      }

      return { ok: true };
    },
  },
];
