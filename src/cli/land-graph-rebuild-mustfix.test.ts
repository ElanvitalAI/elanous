import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listHarnessQueue } from '../harness/harness-queue.js';
import { resourceFacts } from '../kit/resource-facts/index.js';
import { liveReviewIo } from '../kit/stage-ledger/review-live.js';
import { recordReviewResult } from '../kit/stage-ledger/review.js';
import { parseLandTrainPolicy } from '../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../land-graph/train/proof-only.js';
import { queueReviewedPrRebuild, readTerraReview } from './land-graph-cli.js';

const MODEL = resourceFacts().review.primary;
const ON_BASE = { onBase: (paths: readonly string[]) => paths };
const POLICY = { base: 'main', seat: 'OP' };

test('queueReviewedPrRebuild carries legacy mustFix even when securityFindings are also present', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-mustfix-legacy-'));
  try {
    const head = 'e'.repeat(40);
    const finding = 'Core defect beside security finding\nwith second line';
    const reviewDir = join(root, 'review-results');
    mkdirSync(reviewDir, { recursive: true });
    const target = { repo: 'fixture/rebuild', cwd: root };

    // Before review exists: queues without findings, then reconciles once review arrives.
    const initial = await queueReviewedPrRebuild(reviewDir, { number: 41, head, files: ['a.ts'] }, target, POLICY, root, ON_BASE);
    expect(initial.existing).toBe(false);

    writeFileSync(join(reviewDir, `pr-41-${head.slice(0, 12)}.json`), JSON.stringify({
      reviewed: true,
      verdict: 'fail',
      headCommit: head,
      model: MODEL,
      findings: [],
      securityFindings: ['auth:missing guard'],
      mustFix: [finding],
    }));

    // Admission read (postLand=false) preserves 3-axis separation; postLand/rebuild read preserves mustFix.
    expect(readTerraReview(reviewDir, 41, head, false)).toEqual({
      verdict: 'fail',
      securityFindings: ['security:auth:missing guard'],
    });
    expect(readTerraReview(reviewDir, 41, head, true)).toEqual({
      verdict: 'fail',
      securityFindings: ['security:auth:missing guard'],
      mustFix: [finding],
    });

    const reconciled = await queueReviewedPrRebuild(reviewDir, { number: 41, head, files: ['a.ts'] }, target, POLICY, root, ON_BASE);
    expect(reconciled.existing).toBe(false);
    expect(reconciled.id).not.toBe(initial.id);

    // Repeated call is idempotent and does not duplicate the row.
    const repeated = await queueReviewedPrRebuild(reviewDir, { number: 41, head, files: ['a.ts'] }, target, POLICY, root, ON_BASE);
    expect(repeated).toEqual({ id: reconciled.id, existing: true });

    const rows = listHarnessQueue({ root });
    expect(rows.length).toBe(1);
    expect(rows[0]!.input).toContain(finding);
    expect(readFileSync(rows[0]!.launchArgs![2]!, 'utf8')).toContain(finding);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('queueReviewedPrRebuild carries stage-ledger must findings even when securityFindings are also present', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-mustfix-ledger-'));
  try {
    const head = 'f'.repeat(40);
    const finding = 'Ledger core finding beside security finding';
    const reviewDir = join(root, 'review-results');
    mkdirSync(reviewDir, { recursive: true });
    const io = liveReviewIo(root);
    expect(io).not.toBeNull();
    const recorded = recordReviewResult(io!, {
      pr: 42,
      head,
      actor: 'terra',
      via: 'review-loop',
      reviewer: MODEL,
      model: MODEL,
      reviewed: true,
      verdict: 'fail',
      securityFindings: ['auth:missing guard'],
      must: [finding],
    }, new Date('2026-12-27T00:00:00Z'));
    expect(recorded.ok).toBe(true);

    expect(readTerraReview(reviewDir, 42, head, false)).toEqual({
      verdict: 'fail',
      securityFindings: ['auth:missing guard'],
    });
    expect(readTerraReview(reviewDir, 42, head, true)).toEqual({
      verdict: 'fail',
      securityFindings: ['auth:missing guard'],
      mustFix: [finding],
    });

    const queued = await queueReviewedPrRebuild(reviewDir, { number: 42, head, files: ['a.ts'] }, { repo: 'fixture/rebuild', cwd: root }, POLICY, root, ON_BASE);
    expect(queued.existing).toBe(false);
    const rows = listHarnessQueue({ root });
    expect(rows.length).toBe(1);
    expect(rows[0]!.input).toContain(finding);
    expect(readFileSync(rows[0]!.launchArgs![2]!, 'utf8')).toContain(finding);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('readTerraReview(postLand=true) ignores whitespace-only mustFix, malformed JSON, and stale headCommit', () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-mustfix-edges-'));
  try {
    const reviewDir = join(root, 'review-results');
    mkdirSync(reviewDir, { recursive: true });
    const head = '1'.repeat(40);
    const otherHead = `${head.slice(0, 12)}${'2'.repeat(28)}`;

    writeFileSync(join(reviewDir, `pr-43-${head.slice(0, 12)}.json`), JSON.stringify({
      reviewed: true, verdict: 'fail', headCommit: head, model: MODEL,
      securityFindings: ['auth:missing guard'], mustFix: ['   '],
    }));
    expect(readTerraReview(reviewDir, 43, head, true)).toEqual({
      verdict: 'fail',
      securityFindings: ['security:auth:missing guard'],
    });

    writeFileSync(join(reviewDir, `pr-44-${head.slice(0, 12)}.json`), '{not-json');
    expect(readTerraReview(reviewDir, 44, head, true)).toBeNull();

    writeFileSync(join(reviewDir, `pr-45-${head.slice(0, 12)}.json`), JSON.stringify({
      reviewed: true, verdict: 'fail', headCommit: otherHead, model: MODEL,
      securityFindings: ['auth:missing guard'], mustFix: ['stale finding'],
    }));
    expect(readTerraReview(reviewDir, 45, head, true)).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('PR #60021 with product fix clears proof-only refusal for REBUILD-GOAL-CARRY-CORE-MUSTFIX', () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/land-train.yaml'), 'utf8'));
  const cell = 'REBUILD-GOAL-CARRY-CORE-MUSTFIX';
  const sceneFiles = [
    { path: 'src/ux-sim/sim-world/land/OPEN-FINDINGS-CLOSED-REBUILD-GOAL-CARRY-CORE-MUSTFIX.sim.test.ts', removed: '0' },
    { path: 'src/ux-sim/sim-world/land/OPEN-FINDINGS-CLOSED-REBUILD-GOAL-CARRY-CORE-MUSTFIX.ts', removed: '0' },
    { path: 'src/ux-sim/worlds/expect/land/OPEN-FINDINGS-CLOSED-REBUILD-GOAL-CARRY-CORE-MUSTFIX.json', removed: '0' },
    { path: 'src/ux-sim/worlds/packs/land/OPEN-FINDINGS-CLOSED-REBUILD-GOAL-CARRY-CORE-MUSTFIX.yaml', removed: '0' },
  ];
  const facts: ProofFacts = {
    ...policy.proofOnly!,
    kinds: policy.systemLands!.kinds,
    body: '',
    names: [cell],
    cells: [{ id: cell, kind: 'code', owner: 'OP' }],
  };
  expect(proofOnly(sceneFiles, facts)?.reason).toBe(
    `proof only: ${cell} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`,
  );
  expect(proofOnly([...sceneFiles, { path: 'src/cli/land-graph-cli.ts', removed: '1' }], facts)).toBeNull();
});
