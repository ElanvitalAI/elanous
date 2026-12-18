// Test fixture — REVIEW-SUPPLY-ADAPTIVE (대표 12-17): the shipped review split is adaptive now (roles.yaml review = allowed set ⊕ base ·
// review.yaml adaptive). Scenes that test the decision LOGIC over a fixed column (sticky · independence · failure streaks · placement
// fallbacks · the grok cap) pin the 12-13 column — terra 50 : gemini-acp 50 ⇢ grok · no-subscription gemini-acp 100 ⇢ grok — in a
// scratch pack (LLM_POLICY_PACK_DIR) instead of reading the live split. The shipped values are asserted in llm-pack / llm-roles /
// supply.sim tests. Call at module top (before any policy is loaded) · the returned function restores the env (afterAll).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** `pair` = the 12-01 ACP pair column (claude-acp 50 : gemini-acp 50 ⇢ grok · both phases) — the review-mix sim world's S1–S9 scenes. */
export function pinFixedReviewColumn(column: '1213' | 'pair' = '1213'): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'review-fixed-column-'));
  cpSync(resolve(import.meta.dir, '../../../graphs/policies/llm'), dir, { recursive: true });
  const roles = join(dir, 'roles.yaml');
  const text = readFileSync(roles, 'utf8')
    .replace(/^ {4}subscription: {4}\{ order: \[terra, claude-acp, gemini-acp(?:, agy-claude)?(?:, grok)?\].*$/mu, '    subscription:    { order: [terra, gemini-acp], mix: { terra: 50, gemini-acp: 50 }, fallback: [grok] }')
    .replace(/^ {4}no-subscription: \{ order: \[claude-acp, gemini-acp(?:, agy-claude)?(?:, grok)?\].*$/mu, '    no-subscription: { order: [gemini-acp], mix: { gemini-acp: 100 }, fallback: [grok] }');
  if (!text.includes('mix: { terra: 50, gemini-acp: 50 }')) throw new Error('pinFixedReviewColumn: roles.yaml review rows not found');
  writeFileSync(roles, text);
  const review = join(dir, 'review.yaml');
  writeFileSync(review, readFileSync(review, 'utf8').replace(/^ {2}adaptive:\n(?: {4}.*\n)+/mu, ''));
  const prev = process.env.LLM_POLICY_PACK_DIR;
  process.env.LLM_POLICY_PACK_DIR = dir;
  try { (require('./live.js') as typeof import('./live.js')).resetReviewSignalsMemo(); } catch { /* not loaded yet */ }
  return () => {
    if (prev === undefined) delete process.env.LLM_POLICY_PACK_DIR; else process.env.LLM_POLICY_PACK_DIR = prev;
    try { (require('./live.js') as typeof import('./live.js')).resetReviewSignalsMemo(); } catch { /* ignore */ }
    rmSync(dir, { recursive: true, force: true });
  };
}
