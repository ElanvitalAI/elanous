import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { llmPackDir, loadLlmPack, readPolicyDoc } from './llm-pack.js';

test('review section files drive the cached pack and reject broken references', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-sections-'));
  try {
    cpSync(llmPackDir(), dir, { recursive: true });
    const uses = join(dir, 'uses.yaml');
    const root = join(dir, parse(readFileSync(uses, 'utf8')).uses.review.policy_file);
    const doc = parse(readFileSync(root, 'utf8'));
    const before = loadLlmPack(dir);
    expect(before.errors).toEqual([]);
    for (const key of ['reviewers', 'adaptive', 'independence']) {
      expect(doc.review[key].policy_file).toBeString();
      const path = join(dir, doc.review[key].policy_file);
      const leaf = parse(readFileSync(path, 'utf8'));
      expect(before.raw?.uses.uses).toHaveProperty(`review.${key}`, leaf[key]);
      writeFileSync(path, stringify({ ...leaf, [key]: { ...leaf[key], synthetic: true } }));
      expect(loadLlmPack(dir).raw?.uses.uses).toHaveProperty(`review.${key}.synthetic`, true);
      writeFileSync(path, stringify({ ...leaf, [key]: doc.review[key] }));
      expect(loadLlmPack(dir).raw).toBeNull();
      rmSync(path);
      expect(() => readPolicyDoc(uses, 'review-mix')).toThrow(`${path} missing`);
      writeFileSync(path, stringify(leaf));
    }
    doc.review.adaptive = { policy_file: parse(readFileSync(uses, 'utf8')).uses.review.policy_file };
    writeFileSync(root, stringify(doc));
    expect(loadLlmPack(dir).raw).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
