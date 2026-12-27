import { expect, test } from 'bun:test';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadLlmPack, readPolicyDoc } from './llm-pack.js';

test('review policy is composed, reloaded on edit, and diagnosed when missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'llm-review-policy-'));
  try {
    cpSync(join(import.meta.dir, '../../../graphs/policies/llm'), dir, { recursive: true });
    const usesPath = join(dir, 'uses.yaml');
    const reviewPath = join(dir, 'review.yaml');
    const uses = parse(readFileSync(usesPath, 'utf8'));
    expect(uses.uses.review).toEqual({ policy_file: 'review.yaml' });
    expect(loadLlmPack(dir).raw?.uses.uses).toHaveProperty('review.blocked.failure_streak', { runs: 3, block_min: 60 });

    const review = readGraphFile(reviewPath);
    review.review.blocked.failure_streak.block_min = 120;
    writeFileSync(reviewPath, stringify(review));
    expect(loadLlmPack(dir).raw?.uses.uses).toHaveProperty('review.blocked.failure_streak', { runs: 3, block_min: 120 });

    rmSync(reviewPath);
    expect(loadLlmPack(dir)).toMatchObject({ raw: null, errors: [`${reviewPath} missing`] });
    expect(() => readPolicyDoc(usesPath, 'review-mix')).toThrow('review.yaml missing');

    // Older packs can still store the full policy inline.
    uses.uses.review = review.review;
    writeFileSync(usesPath, stringify(uses));
    expect(loadLlmPack(dir).raw?.uses.uses).toHaveProperty('review.blocked.failure_streak', { runs: 3, block_min: 120 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
