import { expect, test } from 'bun:test';
import { checklistEvidencePrRefs } from './checklist-evidence-pr-refs.js';

test('E1 retains SHA-bound reduction while dispatch can see all explicit PRs', () => {
  const refs = checklistEvidencePrRefs(`PR #100 merged ${'a'.repeat(40)}\nPR #101\nseat mail #102`);
  expect(refs.prRefs).toEqual(['100']);
  expect(refs.shaBoundPrRefs).toEqual(['100']);
  expect(refs.explicitPrRefs).toEqual(['100', '101']);
});
