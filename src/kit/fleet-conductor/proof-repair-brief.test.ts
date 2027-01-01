import { expect, test } from 'bun:test';
import { asksForScenes, proofOnlyAnswer, proofRepairBrief } from './light-repair.js';

const refusal = 'proof only: CELL-1 asks for a repair and this changes no product line.';

test('recognizes bounded scene-only follow-ups without inferring product repair', () => {
  expect(asksForScenes('FU: author the missing scene.')).toBe(true);
  expect(asksForScenes('Author the scene that is red on main.')).toBe(true);
  expect(asksForScenes('Author the proof scene.')).toBe(true);
  expect(asksForScenes('Author the scene and fix the product.')).toBe(false);
  expect(asksForScenes('Fix the product and author the proof scene.')).toBe(false);
  expect(asksForScenes('Unknown')).toBe(false);
});

test('scene-only declaration does not override an explicit product repair', () => {
  expect(asksForScenes('Asks for: scenes only\nAlso repair the product.')).toBe(false);
  expect(asksForScenes('Asks for: scenes only')).toBe(true);
});

test('a scenes-only declaration does not override an explicit product repair', () => {
  expect(asksForScenes('Asks for: scenes only\nFix the product.')).toBe(false);
  expect(asksForScenes('Asks for: scenes only')).toBe(true);
});

test('proof-only brief reads the cell named by the refusal and the changed files', () => {
  const brief = proofRepairBrief(refusal, ['test/scene.test.ts'], id => id === 'CELL-1' ? {
    title: 'Repair the product', body: 'A product line is missing.', doneCriterion: 'The repair works.',
    contract: { core: [{ claim: 'The product works.' }] },
  } : null);
  expect(brief).toContain('Cell done-when: The repair works.');
  expect(brief).toContain('The product works.');
  expect(brief).toContain('test/scene.test.ts');
  expect(brief).toContain('PROOF_ONLY_ANSWER: tests only');
  expect(brief).toContain('1. Make the product change the cell asks for');
  expect(brief).toMatch(/Write no scene about this refusal, about this pull request .*GOAL-LAND-REPAIR-<number>-PROOF: that one is not owed/);
});

test('an unread cell is explicitly unknown, never treated as scenes only', () => {
  const brief = proofRepairBrief(refusal, null, () => { throw Error('board offline'); });
  expect(brief).toContain('Cell text could not be read');
  expect(brief).toContain('PR changed files: (not available)');
  expect(proofRepairBrief('other refusal', null, () => null)).toBe('');
});

test('a scene prefix cannot hide product work or another claim', () => {
  const sentence = 'The scene land/EXAMPLE looks at the flow and fixes the product.';
  const answer = `PROOF_ONLY_ANSWER: tests only — "${sentence}"`;
  expect(proofOnlyAnswer(answer, 'CELL-1', { title: 'Scene of EXAMPLE', doneCriterion: sentence }).line).toBeUndefined();
  const clean = 'The scene land/EXAMPLE looks at the flow.';
  expect(proofOnlyAnswer(`PROOF_ONLY_ANSWER: tests only — "${clean}"`, 'CELL-1', { title: 'Scene of EXAMPLE', doneCriterion: clean, body: 'Also repair the product.' }).line).toBeUndefined();
  expect(proofOnlyAnswer(`PROOF_ONLY_ANSWER: tests only — "${clean}"`, 'CELL-1', { title: 'Scene of EXAMPLE', doneCriterion: clean }).line).toBe('Changes: tests only — CELL-1: The scene land/EXAMPLE looks at the flow.');
  expect(proofOnlyAnswer(`PROOF_ONLY_ANSWER: tests only — "${clean}"`, 'CELL-1', { title: 'Scene of EXAMPLE', doneCriterion: clean }).line).toStartWith('Changes: tests only —');
});
