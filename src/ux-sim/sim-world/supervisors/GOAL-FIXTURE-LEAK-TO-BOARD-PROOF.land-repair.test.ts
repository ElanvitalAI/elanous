import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';

test('the board proof needs an explicit tests-only explanation in the PR body', () => {
  const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const id = 'SCENE-TEST-RUN-CANNOT-WRITE-THE-BOARD';
  const facts: ProofFacts = {
    ...policy.proofOnly!, kinds: policy.systemLands!.kinds,
    body: `칸: ${id}`, names: [id], cells: [{ id, kind: 'code', owner: null }],
  };
  const files = [{ path: 'src/ux-sim/sim-world/supervisors/GOAL-FIXTURE-LEAK-TO-BOARD-PROOF.ts', removed: '8' }];
  expect(proofOnly(files, facts)).toEqual({
    cell: 'SCENE-TEST-RUN-CANNOT-WRITE-THE-BOARD', owner: null,
    reason: 'proof only: SCENE-TEST-RUN-CANNOT-WRITE-THE-BOARD asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.',
  });
  expect(proofOnly(files, { ...facts, body: `${facts.body}\nChanges: tests only — this PR strengthens the existing disposable SimKit proof of the operational-board write guard; the guard and checklist implementation already exist on origin/main. No product behavior is changed.` })).toBeNull();
  expect(proofOnly(files, { ...facts, body: `${facts.body}\nChanges: tests only — ` })).not.toBeNull();
});

test('a separate tests-only body line clears the refusal without changing the PR files', () => {
  const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const id = 'SCENE-TEST-RUN-CANNOT-WRITE-THE-BOARD';
  const files = [
    { path: 'src/ux-sim/sim-world/supervisors/GOAL-FIXTURE-LEAK-TO-BOARD-PROOF.land-repair.test.ts', removed: '0' },
    { path: 'src/ux-sim/sim-world/supervisors/GOAL-FIXTURE-LEAK-TO-BOARD-PROOF.ts', removed: '8' },
    { path: 'src/ux-sim/sim-world/supervisors/clash-follow-up-on-the-server.ts', removed: '2' },
  ];
  const facts: ProofFacts = {
    ...policy.proofOnly!, kinds: policy.systemLands!.kinds,
    body: `칸: ${id}`, names: [id], cells: [{ id, kind: 'code', owner: null }],
  };
  const explanation = 'Changes: tests only — the operational-board write guard already exists on origin/main; this PR strengthens its disposable simulation and preserves the merge follow-up scene.';
  expect(proofOnly(files, facts)?.reason).toContain('proof only: SCENE-TEST-RUN-CANNOT-WRITE-THE-BOARD');
  expect(proofOnly(files, { ...facts, body: [facts.body, explanation].join('\n') })).toBeNull();
  expect(proofOnly(files, { ...facts, body: [facts.body, 'Changes: tests only — '].join('\n') })).not.toBeNull();
});

test('only a standalone substantive explanation clears the board proof refusal', () => {
  const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const id = 'SCENE-TEST-RUN-CANNOT-WRITE-THE-BOARD';
  const files = [{ path: 'src/ux-sim/sim-world/supervisors/GOAL-FIXTURE-LEAK-TO-BOARD-PROOF.ts', removed: '8' }];
  const facts: ProofFacts = {
    ...policy.proofOnly!, kinds: policy.systemLands!.kinds,
    body: '', names: [id], cells: [{ id, kind: 'code', owner: null }],
  };
  expect(proofOnly(files, { ...facts, body: 'Summary\nChanges: tests only — the board guard already exists; this strengthens its simulation.\nEvidence' })).toBeNull();
  expect(proofOnly(files, { ...facts, body: 'Summary\r\nChanges: tests only — the board guard already exists; this strengthens its simulation.\r\nEvidence' })).toBeNull();
  expect(proofOnly(files, { ...facts, body: '> Changes: tests only — the board guard already exists' })?.cell).toBe('SCENE-TEST-RUN-CANNOT-WRITE-THE-BOARD');
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only —   \nEvidence' })?.cell).toBe('SCENE-TEST-RUN-CANNOT-WRITE-THE-BOARD');
});

test('the complete PR file set is accepted only with the actual tests-only explanation', () => {
  const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const id = 'SCENE-TEST-RUN-CANNOT-WRITE-THE-BOARD';
  const files = [
    { path: 'src/ux-sim/sim-world/supervisors/GOAL-FIXTURE-LEAK-TO-BOARD-PROOF.land-repair.test.ts', removed: '0' },
    { path: 'src/ux-sim/sim-world/supervisors/GOAL-FIXTURE-LEAK-TO-BOARD-PROOF.ts', removed: '8' },
    { path: 'src/ux-sim/sim-world/supervisors/clash-follow-up-on-the-server.ts', removed: '2' },
  ];
  const facts: ProofFacts = {
    ...policy.proofOnly!, kinds: policy.systemLands!.kinds,
    body: `칸: ${id}`, names: [id], cells: [{ id, kind: 'code', owner: null }],
  };
  expect(proofOnly(files, facts)?.reason).toBe('proof only: SCENE-TEST-RUN-CANNOT-WRITE-THE-BOARD asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.');
  expect(proofOnly(files, { ...facts, body: `${facts.body}\nChanges: tests only — the operational-board write guard already exists on origin/main; this PR strengthens its disposable simulation and preserves the merge follow-up scene.` })).toBeNull();
});
