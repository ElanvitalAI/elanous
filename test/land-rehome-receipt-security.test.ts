import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  landReceiptReviewDir, pickSameHeadReceipt, readFocused, readLandGreenReceipt, readTerraReview,
} from '../src/cli/land-graph-cli.js';
import { fileDeskStore, parseJobKinds, submit } from '../src/kit/gate-desk/index.js';
import { runPregateLightJob } from '../src/kit/gate-desk/live.js';
import { indexPregateReceiptDirs, writePregateReceipt } from '../src/kit/receipt/index.js';
import { acceptReviewRecord } from '../src/kit/resource-facts/index.js';
import { decide } from '../src/land-graph/land-graph.js';
import { createLiveReviewHold, verifyReceiptSecurity } from '../src/land-graph/review-hold.js';
import { runLandTrain, type TrainPorts } from '../src/land-graph/train/body.js';
import { loadLandTrainPolicyFile } from '../src/land-graph/train/live.js';
import { parseLandTrainPolicy } from '../src/land-graph/train/plan.js';

describe('LAND-REHOME-RECEIPT-SECURITY', () => {
  test('rehomed receipt alongside original REVIEW_REQUIRED receipt retains security block and boards security-4 car after terra WARN', async () => {
    const root = mkdtempSync(join(tmpdir(), 'land-rehome-sec-reg-'));
    try {
      const pr = 42863;
      const head = '42863a'.repeat(7).slice(0, 40);
      const originHost = 'sim-origin-hq';
      const rehomeHost = 'sim-rehome-worker';
      const security4Files = ['src/auth/token.ts'];
      const stateRoot = join(root, 'state');
      const seatState = join(root, 'seat-state');
      const configRoot = join(root, 'config');
      const reviewDir = join(configRoot, 'review-results');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(reviewDir, { recursive: true });

      const originalDir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-${originHost}`);
      const originalRaw = ' 4 pass\n 0 fail\n';
      writePregateReceipt(originalDir, {
        pr,
        head,
        host: originHost,
        mode: 'light',
        mergedOk: true,
        status: 'LIGHT_PASS_NOT_FULL_GATE',
        grade: 'L2',
        focused: ['test/auth.test.ts'],
        rawDir: '/tmp/unavailable-origin-raw',
        steps: [{ name: 'focused', exit: 0 }],
        rawSha256: { 'focused.raw': createHash('sha256').update(originalRaw, 'utf8').digest('hex') },
        security: { status: 'REVIEW_REQUIRED', candidates: [{ category: 'auth', path: 'src/auth/token.ts' }] },
      }, {
        pr,
        head,
        host: originHost,
        mode: 'light',
        status: 'LIGHT_PASS_NOT_FULL_GATE',
        grade: 'L2',
        stages: ['focused:0'],
      });

      const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../graphs/policies/job-kinds.yaml'), 'utf8'));
      const store = fileDeskStore(join(stateRoot, 'gate-desk'), () => 1_700_000_000_000);
      const job = submit(store, kinds, {
        kind: 'pregate-light',
        by: 'land-graph-rehome',
        params: { pr: String(pr), head },
      }, 1_700_000_000_000).job;

      const rehomeOut = runPregateLightJob({ ...job, host: rehomeHost }, {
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
              focusedRaw: originalRaw,
              failure: null,
            }),
            '__GATE_DESK_PREGATE_END__',
          ].join('\n'),
        }),
      });
      expect('rc' in rehomeOut && rehomeOut.rc === 0).toBe(true);

      const rehomedDir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-${rehomeHost}`);
      const rehomedReceiptJson = JSON.parse(readFileSync(join(rehomedDir, 'receipt.json'), 'utf8')) as {
        security?: unknown;
      };
      expect(rehomedReceiptJson.security).toEqual({
        status: 'REVIEW_REQUIRED',
        candidates: [],
        scanned: false,
      });
      expect(verifyReceiptSecurity(rehomedDir, pr)).toMatchObject({
        kind: 'local',
        head,
        security: { status: 'REVIEW_REQUIRED', candidates: 0, scanned: false },
      });

      const greenDirs = indexPregateReceiptDirs(seatState, 'PREGATE-GREEN').get(pr) ?? [];
      expect(greenDirs).toHaveLength(2);
      const receipts = greenDirs
        .map((dir) => readLandGreenReceipt(dir, pr, head, () => null))
        .filter((r): r is NonNullable<typeof r> => r !== null);
      const picked = pickSameHeadReceipt(
        receipts,
        (r) => r.dir === rehomedDir,
        (r) => readFocused(r, () => ({ ok: false, stdout: '', missing: false })),
      );
      expect(picked?.dir).toBe(rehomedDir);
      expect(landReceiptReviewDir(pr, head, picked ?? null, greenDirs)).toBe(rehomedDir);

      const admission = createLiveReviewHold({
        stateRoot,
        configRoot,
        accept: (r) => acceptReviewRecord(r).ok,
        carries: () => ({ same: false, unmeasured: false, reason: 'different head' }),
        fetchReceiptSource: () => null,
      });
      const prInfo = { number: pr, head, title: 'rehomed security-4 pr', files: security4Files };
      expect(admission.admission(prInfo, originalDir, null)).toMatchObject({ admit: false, cls: 'review-required' });
      expect(admission.admission(prInfo, rehomedDir, null)).toMatchObject({ admit: false, cls: 'review-required' });

      const landed: number[] = [];
      const verifyOutcomes: ({ reviewRequired: boolean } | { why: string })[] = [];
      const ports: TrainPorts = {
        now: () => 1_700_000_001_000,
        ledger: () => {},
        main: async () => '0'.repeat(40),
        verifyReceipt: async (car) => {
          const rh = admission.admission({ number: car.pr, head: car.head, title: prInfo.title, files: car.files ?? [] }, car.receipt, null);
          const out: { reviewRequired: boolean } | { why: string } = rh.admit
            ? { reviewRequired: false }
            : rh.cls === 'review-required'
              ? { reviewRequired: true }
              : { why: rh.why };
          verifyOutcomes.push(out);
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
          return {
            verdict: terra && rh.admit ? 'PASS' : 'none',
            securityFindings: terra?.securityFindings ?? [],
            findings: terra?.mustFix ?? [],
          };
        },
        build: async (_base, cars) => ({ commit: '1'.repeat(40), merged: [...cars], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'simulated train check green' }),
        land: async (car) => {
          landed.push(car.pr);
          return { landed: true, detail: 'simulated land', mergeSha: '2'.repeat(40) };
        },
      };

      const trainOut = await runLandTrain(
        [{ pr, head, receipt: rehomedDir, files: security4Files, changedLines: 10, priorRefusals: 0, reviewRequired: true }],
        ports,
        parseLandTrainPolicy(loadLandTrainPolicyFile()),
        { root: join(root, 'train-graph') },
      );

      expect(verifyOutcomes[0]).toEqual({ reviewRequired: true });
      expect(verifyOutcomes.at(-1)).toEqual({ reviewRequired: false });
      expect(readTerraReview(reviewDir, pr, head)).toEqual({ verdict: 'WARN', securityFindings: [] });
      expect(admission.admission(prInfo, rehomedDir, null)).toMatchObject({ admit: true, via: 'clear' });
      expect(trainOut.status).toBe('done');
      expect(landed).toEqual([42863]);
      expect(decide({
        pr: { ...prInfo, state: 'OPEN', base: 'main', headRef: 'sim-42863', draft: false, author: 'OP' },
        receipt: picked ?? null,
        olderReceiptHead: null,
        focused: { pass: 4, fail: 0 },
        hold: null,
        security: [],
        landedBefore: false,
        terra: readTerraReview(reviewDir, pr, head),
        reviewHold: admission.admission(prInfo, rehomedDir, null),
      }).action).toBe('land');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
