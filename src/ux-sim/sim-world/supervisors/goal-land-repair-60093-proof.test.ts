import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';

const CELL = 'COEVO-DESIGN-MOCK-SCREEN-VERIFY';
const PR_FILES = [{ path: 'src/ux-sim/sim-world/ops/coevo-design-mock-screen-verify.ts', removed: '0' }];
const REFUSAL = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;

test('PR #60093 body note clears the proof-only refusal without changing product code', () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const note = readFileSync(join(import.meta.dir, '../../../../artifacts/pr-body-note-60093.txt'), 'utf8');
  const facts: ProofFacts = {
    ...policy.proofOnly!,
    kinds: policy.systemLands!.kinds,
    body: note,
    names: [CELL],
    cells: [{ id: CELL, kind: 'code', owner: 'TC' }],
  };

  expect(proofOnly(PR_FILES, { ...facts, body: '' })?.reason).toBe(REFUSAL);
  expect(note).toContain('PR #60093');
  expect(note).toContain('Changes: tests only — this PR strengthens the existing COEVO-DESIGN-MOCK-SCREEN-VERIFY simulation');
  expect(proofOnly(PR_FILES, facts)).toBeNull();
});
