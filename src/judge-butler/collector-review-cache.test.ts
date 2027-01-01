import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signingCache } from '../kit/pr-facts/sign-cache.js';
import { collectPrFacts } from './collector.js';

// not-policy: numeric values below are arbitrary fixture IDs, head length, and cache timing.
test('same-process collection notices changed security findings without ledger changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'collector-security-'));
  try {
    const head = 'a'.repeat(40);
    const cache = signingCache(root, pr => ({ pr, landed: true }), () => {}, {
      file: join(root, 'sign.json'), epoch: () => 'unchanged', inactiveRefreshTicks: 10,
    });
    let findings: string[] = [];
    const fixtureDuration = 10;
    const deps = {
      merged: new Map([[123, head]]), landedHead: () => head, cacheDir: root,
      prMeta: () => ({ head, files: ['src/example.ts'], title: 'example', body: null, headRef: null }),
      receipt: () => null, security: () => findings, signingCache: cache,
      budget: { budgetMs: fixtureDuration, hardBudgetMs: fixtureDuration, carryMaxMs: fixtureDuration, clock: () => 0 },
    };
    expect(collectPrFacts([123], deps).get(123)?.securityFindings).toEqual([]);
    findings = ['new security finding'];
    expect(collectPrFacts([123], deps).get(123)?.securityFindings).toEqual(['new security finding']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('same-process collection notices a review file change without ledger changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'collector-review-'));
  try {
    const head = 'a'.repeat(40);
    const reviewFile = join(root, 'review.json');
    writeFileSync(reviewFile, JSON.stringify({ reviewCoreClear: true, securityClear: true, reviewOpenCore: [] }));
    const cache = signingCache(root, pr => ({ pr, landed: true }), () => {}, {
      file: join(root, 'sign.json'), epoch: () => 'unchanged', inactiveRefreshTicks: 10,
    });
    const fixtureDuration = 10;
    const deps = {
      merged: new Map([[123, head]]), landedHead: () => head, cacheDir: root,
      prMeta: () => ({ head, files: ['src/example.ts'], title: 'example', body: null, headRef: null }),
      receipt: () => null, security: () => [], signingCache: cache,
      contractReview: () => JSON.parse(readFileSync(reviewFile, 'utf8')),
      budget: { budgetMs: fixtureDuration, hardBudgetMs: fixtureDuration, carryMaxMs: fixtureDuration, clock: () => 0 },
    };
    const first = collectPrFacts([123], deps).get(123);
    expect(first?.reviewCoreClear).toBe(true);
    expect(first?.reviewOpenCore).toEqual([]);
    writeFileSync(reviewFile, JSON.stringify({ reviewCoreClear: false, securityClear: true, reviewOpenCore: ['new core finding'] }));
    const second = collectPrFacts([123], deps).get(123);
    expect(second?.reviewCoreClear).toBe(false);
    expect(second?.reviewOpenCore).toEqual(['new core finding']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('same-process collection rejects a broken review and recovers when it is repaired', () => {
  const root = mkdtempSync(join(tmpdir(), 'collector-review-broken-'));
  try {
    const head = 'c'.repeat(40);
    const reviewFile = join(root, 'review.json');
    writeFileSync(reviewFile, JSON.stringify({ reviewCoreClear: true, securityClear: true, reviewOpenCore: [] }));
    const cache = signingCache(root, pr => ({ pr, landed: true }), () => {}, {
      file: join(root, 'sign.json'), epoch: () => 'unchanged', inactiveRefreshTicks: 10,
    });
    const fixtureDuration = 10;
    const deps = {
      merged: new Map([[123, head]]), landedHead: () => head, cacheDir: root,
      prMeta: () => ({ head, files: ['src/example.ts'], title: 'example', body: null, headRef: null }),
      receipt: () => null, security: () => [], signingCache: cache,
      contractReview: () => JSON.parse(readFileSync(reviewFile, 'utf8')),
      budget: { budgetMs: fixtureDuration, hardBudgetMs: fixtureDuration, carryMaxMs: fixtureDuration, clock: () => 0 },
    };
    expect(collectPrFacts([123], deps).get(123)?.reviewCoreClear).toBe(true);
    writeFileSync(reviewFile, '{broken');
    expect(() => collectPrFacts([123], deps)).toThrow();
    writeFileSync(reviewFile, JSON.stringify({ reviewCoreClear: false, securityClear: true, reviewOpenCore: ['repaired review'] }));
    const recovered = collectPrFacts([123], deps).get(123);
    expect(recovered?.reviewCoreClear).toBe(false);
    expect(recovered?.reviewOpenCore).toEqual(['repaired review']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('same-process collection notices review findings cleared without ledger changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'collector-review-cleared-'));
  try {
    const head = 'b'.repeat(40);
    const reviewFile = join(root, 'review.json');
    writeFileSync(reviewFile, JSON.stringify({ reviewCoreClear: false, securityClear: true, reviewOpenCore: ['open'] }));
    const cache = signingCache(root, pr => ({ pr, landed: true }), () => {}, {
      file: join(root, 'sign.json'), epoch: () => 'unchanged', inactiveRefreshTicks: 10,
    });
    const fixtureDuration = 10;
    const deps = {
      merged: new Map([[123, head]]), landedHead: () => head, cacheDir: root,
      prMeta: () => ({ head, files: ['src/example.ts'], title: 'example', body: null, headRef: null }),
      receipt: () => null, security: () => [], signingCache: cache,
      contractReview: () => JSON.parse(readFileSync(reviewFile, 'utf8')),
      budget: { budgetMs: fixtureDuration, hardBudgetMs: fixtureDuration, carryMaxMs: fixtureDuration, clock: () => 0 },
    };
    const first = collectPrFacts([123], deps).get(123);
    expect(first?.reviewCoreClear).toBe(false);
    expect(first?.reviewOpenCore).toEqual(['open']);
    writeFileSync(reviewFile, JSON.stringify({ reviewCoreClear: true, securityClear: true, reviewOpenCore: [] }));
    const second = collectPrFacts([123], deps).get(123);
    expect(second?.reviewCoreClear).toBe(true);
    expect(second?.reviewOpenCore).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
