// MODEL-PICK-USE-FROM-ROLE (Terra #40656 r2 ② FU) — verify that pickHandModel receives the seat's `use`
// (review / judge / implementation) purely from the seat-role ledger fact (graphs/policies/seat-roles.yaml),
// never from keyword grounding over seat names.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSeatRoles, parseSeatRoles, seatUseOf } from '../kit/seat-area/index.js';
import {
  claimModelDirective, directiveFor, handPlan, readSeatModelDirective, seatUseFor, type HandPlan,
} from './model-by-difficulty.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const glmOnlyPlan: HandPlan = {
  tiers: {
    hard: handPlan().tiers.easy.slice(0, 2),
    medium: handPlan().tiers.easy.slice(0, 2),
    easy: handPlan().tiers.easy.slice(0, 2),
  },
  fallback: handPlan().fallback,
  source: 'pack',
};

const judgeOnlyPlan: HandPlan = {
  tiers: {
    hard: [
      { provider: 'fake-fast', model: 'fake-fast-1', accounts: 'fake-fast', uses: { implementation: true, review: false, judge: false, chat: true } },
      { provider: 'fake-judge', model: 'fake-judge-1', accounts: 'fake-judge', uses: { implementation: true, review: true, judge: true, chat: true } },
    ],
    medium: [
      { provider: 'fake-fast', model: 'fake-fast-1', accounts: 'fake-fast', uses: { implementation: true, review: false, judge: false, chat: true } },
      { provider: 'fake-judge', model: 'fake-judge-1', accounts: 'fake-judge', uses: { implementation: true, review: true, judge: true, chat: true } },
    ],
    easy: [
      { provider: 'fake-fast', model: 'fake-fast-flash', accounts: 'fake-fast', uses: { implementation: true, review: false, judge: false, chat: true } },
      { provider: 'fake-judge', model: 'fake-judge-1', accounts: 'fake-judge', uses: { implementation: true, review: true, judge: true, chat: true } },
    ],
  },
  fallback: ['subscription-headroom', 'credits-by-balance'],
  source: 'pack',
};

test('shipped seat-roles.yaml declares review/judge uses and rejects unknown use values', () => {
  const shipped = loadSeatRoles();
  expect(seatUseOf('REVIEW-1', shipped)).toBe('review');
  expect(seatUseOf('JUD-1', shipped)).toBe('judge');
  expect(seatUseOf('HAND-01', shipped)).toBe('implementation');
  expect(seatUseOf('OP', shipped)).toBe('implementation');
  expect(() => parseSeatRoles(`version: 1\nseats:\n  BAD:\n    kind: hand\n    pool: true\n    use: magic\n`)).toThrow('BAD.use');
});

test('directiveFor passes seat-role use to pickHandModel: REVIEW-1 refuses GLM, JUD-1 skips judge:false, HAND-01 keeps implementation', () => {
  const shipped = loadSeatRoles();
  const now = new Date('2026-12-01T08:00:00Z');
  const easyFacts = { cellId: 'DOC-CELL', paths: ['docs/a.md'] };
  const mediumFacts = { cellId: 'SEC-CELL', paths: ['src/nexus/members/members-api.ts'] };

  // REVIEW-1 (seat-roles.yaml REVIEW*: use review) never picks GLM on GLM-only plan -> null directive.
  expect(directiveFor({
    seat: 'REVIEW-1', cell: 'DOC-CELL', facts: easyFacts, usedShare: () => 0, by: 'test', now,
    pick: { plan: glmOnlyPlan }, seatRoles: shipped,
  })).toBeNull();

  // REVIEW-1 on the shipped pack picks non-GLM for medium cells (uses.review: false filters GLM out).
  const reviewMedium = directiveFor({
    seat: 'REVIEW-1', cell: 'SEC-CELL', facts: mediumFacts, usedShare: () => 0, by: 'test', now,
    pick: { creditsAllowed: () => true }, seatRoles: shipped,
  });
  expect(reviewMedium).not.toBeNull();
  expect(reviewMedium!.model.includes('glm')).toBe(false);

  // JUD-1 (seat-roles.yaml JUD*: use judge) skips models with uses.judge: false and picks fake-judge.
  const judgePick = directiveFor({
    seat: 'JUD-1', cell: 'DOC-CELL', facts: easyFacts, usedShare: () => 0, by: 'test', now,
    pick: { plan: judgeOnlyPlan, paysBySubscription: () => true }, seatRoles: shipped,
  });
  expect(judgePick).toMatchObject({ provider: 'fake-judge', model: 'fake-judge-1' });

  // HAND-01 (seat-roles.yaml HAND-*: implementation) picks the first implementation model cleanly.
  const handPick = directiveFor({
    seat: 'HAND-01', cell: 'DOC-CELL', facts: easyFacts, usedShare: () => 0, by: 'test', now,
    pick: { plan: judgeOnlyPlan, paysBySubscription: () => true }, seatRoles: shipped,
  });
  expect(handPick).toMatchObject({ provider: 'fake-fast', model: 'fake-fast-flash' });
});

test('no keyword grounding: use comes strictly from seat-role ledger fact, not seat name substrings', () => {
  const customRoles = parseSeatRoles(`version: 1
default:
  kind: hand
  pool: true
seats:
  ALPHA-9:
    kind: hand
    pool: true
    use: review
  REVIEW-99:
    kind: hand
    pool: true
    use: implementation
  BETA-7:
    kind: judge
    pool: false
`);
  const now = new Date('2026-12-01T08:05:00Z');
  const easyFacts = { cellId: 'TEST-1', paths: ['docs/a.md'] };

  // ALPHA-9 has no "review" keyword in its name, yet ledger `use: review` blocks GLM.
  expect(seatUseFor('ALPHA-9', customRoles)).toBe('review');
  expect(directiveFor({
    seat: 'ALPHA-9', cell: 'TEST-1', facts: easyFacts, usedShare: () => 0, by: 'test', now,
    pick: { plan: glmOnlyPlan }, seatRoles: customRoles,
  })).toBeNull();

  // REVIEW-99 has "REVIEW" in its name, yet ledger `use: implementation` permits GLM.
  expect(seatUseFor('REVIEW-99', customRoles)).toBe('implementation');
  const implOverride = directiveFor({
    seat: 'REVIEW-99', cell: 'TEST-1', facts: easyFacts, usedShare: () => 0, by: 'test', now,
    pick: { plan: glmOnlyPlan }, seatRoles: customRoles,
  });
  expect(implOverride).not.toBeNull();
  expect(implOverride!.model).toContain('glm');

  // BETA-7 has no "JUD" keyword in its name, yet `kind: judge` (absent `use`) derives `judge`.
  expect(seatUseFor('BETA-7', customRoles)).toBe('judge');

  // Explicit `pick.use` still overrides the ledger when a caller specifies it intentionally.
  const explicit = directiveFor({
    seat: 'ALPHA-9', cell: 'TEST-1', facts: easyFacts, usedShare: () => 0, by: 'test', now,
    pick: { plan: glmOnlyPlan, use: 'implementation' }, seatRoles: customRoles,
  });
  expect(explicit).not.toBeNull();

  // claimModelDirective propagates `seatRoles` into directiveFor & seat-model file writing.
  const root = mkdtempSync(join(tmpdir(), 'model-use-role-'));
  tempDirs.push(root);
  const refused = claimModelDirective('ALPHA-9', 'CELL-CLAIM-1', { title: 'docs/a.md' }, {
    root, usedShare: () => 0, priorAttempts: () => 0, pick: { plan: glmOnlyPlan }, seatRoles: customRoles, now,
  });
  expect(refused?.model).toBeUndefined();
  expect(readSeatModelDirective(root, 'ALPHA-9')).toBeNull();

  const allowed = claimModelDirective('REVIEW-99', 'CELL-CLAIM-2', { title: 'docs/a.md' }, {
    root, usedShare: () => 0, priorAttempts: () => 0, pick: { plan: glmOnlyPlan }, seatRoles: customRoles, now,
  });
  expect(allowed?.model).toContain('glm');
  expect(readSeatModelDirective(root, 'REVIEW-99')?.model).toContain('glm');
});
