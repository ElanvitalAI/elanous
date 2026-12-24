import { describe, expect, test } from 'bun:test';
import { vetoFor, type PrInfo } from '../src/land-graph/land-graph.js';
import { REFUSED as refusal } from '../src/worker/capsule-security-result.js';
const pr: PrInfo = { number: 983, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'change', author: 'sim', files: ['src/example.ts'] };
const deps = { org: {}, judHold: () => null };

describe('capsule refusal at land', () => {
  test('a refusal in the PR body is held with the refusal as reason', () => {
    const result = vetoFor(deps, {}, { ...pr, body: `${refusal}, security files changed: src/example.ts` });
    if (!result?.includes(refusal)) throw new Error(`expected a hold naming ${refusal}; observed ${String(result)}`);
  });
  test('unrelated words do not hold the PR', () => {
    const result = vetoFor(deps, {}, { ...pr, body: 'The capsule guard refuses security changes.' });
    expect(result, `expected no hold for a paraphrase; observed ${String(result)}`).toBeNull();
  });
});
