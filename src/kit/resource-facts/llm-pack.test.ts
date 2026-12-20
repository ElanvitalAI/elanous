// LLM-ROUTING-POLICY-PACK (대표 12-01 08:0x) — the shipped pack graphs/policies/llm/ read as one: views equal what the consumers used to
// read from the old files · the old paths are aliases · lint refusals. Literal expectations (OPS-RULES 11), independent of the product.
import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadAuthoringPolicy } from '../authoring-llm/index.js';
import { loadClaudeHandsPolicy } from '../claude-hands/index.js';
import { loadReviewMixPolicy } from '../review-mix/index.js';
import { cellDifficulty } from '../../seat/model-by-difficulty.js';
import { lintPack } from './llm-accounts.js';
import { composeLlmAccounts, llmDifficultyRules, llmPackView, readLlmPackRaw, readPolicyDoc, runtimeRouteOf, type LlmPackRaw } from './llm-pack.js';
import { lintLlmPack, llmPolicyShowLines, useSteps } from './llm-pack-lint.js';

const REPO = resolve(import.meta.dir, '../../..');
const PACK = join(REPO, 'graphs', 'policies', 'llm');
const shipped = (): LlmPackRaw => { const r = readLlmPackRaw(PACK); expect(r.errors).toEqual([]); return r.raw!; };
const clone = (): LlmPackRaw => structuredClone(shipped()) as LlmPackRaw;
const uses = (p: LlmPackRaw) => p.uses.uses as Record<string, Record<string, unknown>>;
// ROLE-MODEL-TIERS-MIX: the review mix / fallback and the hand tiers are roles.yaml rows now (tier × phase column).
type Col = { order: string[]; mix?: Record<string, number>; fallback?: string[] };
const col = (p: LlmPackRaw, tier: string, phase = 'no-subscription'): Col => ((p.roles as { tiers: Record<string, Record<string, Col>> }).tiers[tier]![phase]!);

test('shipped pack: three files · lint clean · every use row present', () => {
  const p = shipped();
  expect(lintLlmPack(p)).toEqual([]);
  expect(Object.keys(uses(p))).toEqual(['implement', 'review', 'author', 'judge', 'loop-voice', 'op-seat']);
});

test('views keep the values the consumers read before (moved unchanged)', () => {
  const acc = lintPack(llmPackView('llm-accounts'));
  expect(acc.errors).toEqual([]);
  expect(acc.pack!.providers['openai-codex']!.order).toEqual(['team', 'third', 'default']);
  // OR-HANDS-FIRST-CLASS (대표 12-01 17:0x): OpenRouter neon ⊕ GLM first · credits-by-balance before subscription while codex is out.
  // LLM-COST-DOWN (CEO 12-01 22:5x «OR 과소비 · neon 줄이고 glm»): zai GLM ⊕ grok first · OpenRouter only as fallback.
  expect(acc.pack!.handModels!.tiers).toEqual({ hard: ['glm', 'grok', 'or-glm', 'or-luna', 'or-hydrogen'], medium: ['glm', 'glm-flash', 'grok', 'or-glm', 'or-glm-flash', 'or-luna', 'or-haiku', 'or-hydrogen'], easy: ['glm-flash', 'glm', 'grok', 'or-glm-flash', 'or-glm', 'or-luna', 'or-haiku'] });
  // LLM-HYDROGEN-SUB-FIRST (대표 12-07 13:1x «glm 구독 먼저 그다음 openrouter»): subscription headroom before credits in both phases.
  expect(acc.pack!.handModels!.fallback).toEqual(['subscription-headroom', 'credits-by-balance']);
  expect(acc.pack!.providers.openrouter!.accounts.default!.dailyCreditBudget).toBe(300);
  const review = loadReviewMixPolicy();
  expect(review.mix).toEqual({ terra: 0, 'claude-acp': 34, 'gemini-acp': 33, 'agy-claude': 33 });   // REVIEW-SUPPLY-ADAPTIVE 12-17: allowed set ⊕ base · REVIEW-MIX-DROP-GROK 12-18 지시
  expect(review.whenBlocked).toEqual([]);
  expect(review.geminiUsageBlockMin).toBe(60);
  expect(review.forbid).toEqual(['glm', 'zai', 'z-ai', 'zhipu']);
  const author = loadAuthoringPolicy();
  expect(author.fallback).toEqual([{ acpBackend: 'claude', model: 'opus' }, { acpBackend: 'agy', model: 'gemini-4-carbon-high' }]);
  expect(author.acpTimeoutSec).toBe(600);
  const hands = loadClaudeHandsPolicy();
  expect(hands.launch).toEqual({ command: 'claude', args: ['--dangerously-skip-permissions'], model: 'opus' });
  expect(hands.accounts).toEqual({ default: { hands: false, review: true, resetHint: null }, third: { hands: true, review: true, resetHint: null } });
  expect(hands.fuel.stopAt).toBe(0.8);   // CLAUDE-STOP-80 (대표 12-13 14:2x)
  expect(hands.route.tiers).toEqual(['hard']);
});

test('the old paths are aliases: each resolves to the same view', () => {
  expect(readPolicyDoc(join(REPO, 'graphs/policies/review-mix.yaml'), 'review-mix')).toEqual(llmPackView('review-mix'));
  expect(readPolicyDoc(join(REPO, 'graphs/policies/authoring-llm.yaml'), 'authoring')).toEqual(llmPackView('authoring'));
  expect(readPolicyDoc(join(REPO, 'graphs/policies/claude-hands.yaml'), 'claude-hands')).toEqual(llmPackView('claude-hands'));
  expect(loadReviewMixPolicy(join(REPO, 'graphs/policies/review-mix.yaml')).mix).toEqual({ terra: 0, 'claude-acp': 34, 'gemini-acp': 33, 'agy-claude': 33 });
  // a pack file path itself reads as the view (never the raw uses.yaml)
  expect(loadReviewMixPolicy(join(REPO, 'graphs/policies/llm/uses.yaml')).whenBlocked).toEqual([]);
  expect(loadAuthoringPolicy(join(REPO, 'graphs/policies/llm/uses.yaml')).acpTimeoutSec).toBe(600);
  expect(parse(readFileSync(join(REPO, 'graphs/policies/llm-accounts.yaml'), 'utf8'))).toEqual({ version: 1, alias_of: 'llm/accounts.yaml', view: 'llm-accounts' });
});

test('difficulty rules moved from code constants: hard 5 · medium 2 · wide 5 · six hot files', () => {
  expect(llmDifficultyRules()).toEqual({ hardAt: 5, mediumAt: 2, wideChangeFiles: 5,
    hotFiles: ['src/attach/attach-app.ts', 'attach-app.ts', 'src/els/server.ts', 'elements/index.ts', 'src/land-graph/', 'src/tui/entry.ts'] });
  expect(cellDifficulty({ cellId: 'X', paths: ['src/els/server.ts'] }).tier).toBe('hard');
  expect(cellDifficulty({ cellId: 'X', paths: ['src/a.ts'] }, { hardAt: 5, mediumAt: 2, wideChangeFiles: 5, hotFiles: ['src/a.ts'] }).tier).toBe('hard');
  expect(cellDifficulty({ cellId: 'X-RED', paths: ['src/a.ts'] }).tier).toBe('medium');
  expect(cellDifficulty({ cellId: 'DOCS', paths: ['docs/a.md'] }).tier).toBe('easy');
});

test('runtimes (CEO 12-01): hard ⊕ medium P0 → claude-hand · medium ⊕ easy → agy-hand · codex-hand paused until 12-02 16:00 KST', () => {
  const r = runtimeRouteOf(shipped());
  expect(r.tiers.hard![0]).toBe('claude-hand');
  expect(r.tiers.hard![1]).toBe('hand-tab');
  expect(r.tiers.medium![0]).toBe('hand-tab');
  expect(r.tiers.easy![0]).toBe('hand-tab');
  expect(r.p0.medium![0]).toBe('claude-hand');
  // the 12-01 codex-hand pause has since left the shipped hands policy (test drift · REVIEW-CLAUDE-THIRD-1213 focused run)
  expect(r.pause.map(x => [x.kind, x.untilMs])).toEqual([]);
});

test('chains: each use expanded in order (payer · credits)', () => {
  const p = shipped();
  const line = (u: Parameters<typeof useSteps>[1]) => useSteps(p, u).map(s => `${s.id}@${s.payer}${s.credits ? '$' : ''}`).join(' > ');
  expect(line('implement')).toBe('hands@hands > subscription-headroom@hands > credits-by-balance@hands$');   // LLM-HYDROGEN-SUB-FIRST: subscriptions first
  expect(line('review')).toBe('claude-acp@claude > gemini-acp@agy:gemini > agy-claude@agy:claude');   // REVIEW-SUPPLY-ADAPTIVE 12-17 · grok out 12-18 지시
  expect(line('author')).toBe('acp:claude/opus@claude > acp:agy/gemini-4-carbon-high@agy:gemini');
  expect(line('judge')).toBe('codex@openai-codex > codex-credits@openai-codex$ > openrouter@openrouter$');
  expect(line('loop-voice')).toBe('route:terra-default@openai-codex > route:terra-team@openai-codex > route:terra-third@openai-codex > route:grok@grok > route:glm-openrouter@openrouter$ > route:claude-acp@claude');
  // op-seat reads the apex chain (uses.yaml loop-voice.grades.apex) — BRAIN-APEX-DROP-SOL (대표 12-19): the three codex terra accounts first, no sol
  expect(line('op-seat')).toBe('route:terra-default@openai-codex > route:terra-team@openai-codex > route:terra-third@openai-codex > route:gemini-acp@agy > route:grok@grok > route:claude-acp@claude');
});

test('lint refusals: mix ≠ 100 · GLM reviewer / author · a chain step that does not resolve · no on_exhausted · credits without a floor · agy group without windows', () => {
  let p = clone(); col(p, 'review').mix!['gemini-acp'] = 23;
  expect(lintLlmPack(p)).toContain('uses.yaml uses.review.mix: weights must sum to 100 (got 90)');
  expect(lintLlmPack(p)).toContain('roles.yaml tiers.review.no-subscription.mix: weights must sum to 100 (got 90)');
  p = clone(); col(p, 'review').fallback = ['grok', 'glm'];
  expect(lintLlmPack(p).some(e => e.includes('GLM is never a reviewer'))).toBe(true);
  p = clone(); (uses(p).author!.fallback as unknown[]).push({ acp_backend: 'claude', model: 'glm-5.3' });
  expect(lintLlmPack(p)).toContain('uses.yaml uses.author.fallback: GLM is never an author');
  p = clone(); uses(p)['loop-voice']!.fallback = ['route:nowhere'];
  expect(lintLlmPack(p)).toContain('uses.yaml uses.loop-voice: step route:nowhere does not resolve (unknown reviewer / backend / route / step or no agy group)');
  p = clone(); delete uses(p).judge!.on_exhausted;
  expect(lintLlmPack(p)).toContain('uses.yaml uses.judge.on_exhausted: required — the chain must end somewhere (never a silent stall)');
  p = clone(); delete ((p.accounts.providers as Record<string, { accounts: Record<string, Record<string, unknown>> }>).openrouter!.accounts.default!).credit_floor;
  expect(lintLlmPack(p)).toContain('accounts.yaml providers.openrouter.accounts.default: may spend credits for implement but has no daily_credit_budget and credit_floor');
  p = clone(); delete ((p.accounts.agy as { groups: Record<string, Record<string, unknown>> }).groups.gemini!.windows as Record<string, unknown>).five_hour;
  expect(lintLlmPack(p)).toContain('accounts.yaml agy.groups.gemini.windows.five_hour.stop_at: a share in (0, 1]');
  p = clone(); delete (p.hands as Record<string, unknown>).runtimes;
  expect(lintLlmPack(p)).toContain('hands.yaml runtimes view: llm pack hands.yaml: invalid runtimes.(missing — the hand runtime allocation)');
  p = clone(); uses(p).review!.pays = 'whatever';
  expect(lintLlmPack(p)).toContain('uses.yaml uses.review.pays: one of subscription | credits | credits_first | credits_only');
});

test('a scratch pack dir (LLM_POLICY_PACK_DIR) is read the same way · an edit is seen on the next read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'llm-pack-'));
  const prev = process.env.LLM_POLICY_PACK_DIR;
  try {
    cpSync(PACK, dir, { recursive: true });
    process.env.LLM_POLICY_PACK_DIR = dir;
    expect(loadReviewMixPolicy().mix['gemini-acp']).toBe(33);
    const doc = parse(readFileSync(join(dir, 'roles.yaml'), 'utf8')) as { tiers: { review: Record<string, Col> } };
    doc.tiers.review['no-subscription']!.order = ['claude-acp', 'gemini-acp']; doc.tiers.review['no-subscription']!.mix = { 'claude-acp': 70, 'gemini-acp': 30 };
    writeFileSync(join(dir, 'roles.yaml'), stringify(doc));
    expect(loadReviewMixPolicy().mix).toEqual({ terra: 0, 'claude-acp': 70, 'gemini-acp': 30 });
    expect(composeLlmAccounts(readLlmPackRaw(dir).raw!).hand_models).toBeDefined();
  } finally {
    if (prev === undefined) delete process.env.LLM_POLICY_PACK_DIR; else process.env.LLM_POLICY_PACK_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('show: one table — five use rows · the hand rows · pause active before the reset', () => {
  const lines = llmPolicyShowLines(shipped(), { dir: 'graphs/policies/llm', lint: [], nowMs: Date.parse('2026-12-01T09:00:00+09:00') });
  expect(lines[0]!.endsWith('· graphs/policies/llm (accounts · uses · hands · roles) · lint clean')).toBe(true);
  expect(lines.filter(l => /^(implement|review|author|judge|loop-voice|op-seat) /u.test(l)).length).toBe(6);
  expect(lines.some(l => l.startsWith('review ') && !l.includes('grok') && !l.includes('terra') && l.includes('claude-acp 34 · gemini-acp 33') && l.includes('waiver'))).toBe(true);
  expect(lines.some(l => l.startsWith('author ') && l.includes('acp:claude/opus') && l.includes('acp:agy/gemini-4-carbon-high') && l.includes('credits_only'))).toBe(true);
  expect(lines.some(l => l.startsWith('  pause     codex-hand'))).toBe(false); // the 12-01 pause left the shipped policy (test drift)
  expect(lines.some(l => l.startsWith('  hard      claude-hand(claude/opus) → hand-tab('))).toBe(true);
});

// TERRA-OP-ONLY (대표 12-01 11:3x «eln OP 빼고는 terra 사용을 안 하도록») ⊕ HAND-ACTIVE-POOL ⊕ LOOP-VOICE-MODEL — literals.
test('terra-op-only: the shipped pack names terra only in op-seat · no hand tier starts with terra · no review fallback terra', () => {
  const p = shipped();
  const tiers = (composeLlmAccounts(p, 'no-subscription').hand_models as { tiers: Record<string, string[]> }).tiers;
  expect(tiers.hard![0]).toBe('glm');
  expect(tiers.medium![0]).toBe('glm');
  expect(tiers.easy![0]).toBe('glm-flash');
  for (const row of Object.values(tiers)) expect(row.includes('terra')).toBe(false);
  expect(col(p, 'review').fallback).toEqual([]);   // REVIEW-SUPPLY-ADAPTIVE: grok is a member of the split, not a fallback
  expect(uses(p)['op-seat']!.primary).toBe('roles');
  expect((p.hands as { active_pool: { size: number; models: Record<string, number> } }).active_pool).toMatchObject({ size: 44, paced: true, models: {}, paid: 'off' });
});

test('terra-op-only lint: terra in a hand tier · a review fallback · a review mix weight · a voice route · the active pool → refused; op-seat keeps it', () => {
  // the no-subscription column (codex out) — terra there is refused; the subscription column may name it (대표 18:0x table)
  let p = clone(); col(p, 'hand-hard').order = ['terra'];
  expect(lintLlmPack(p)).toContain("hands.yaml tiers.hard: terra is the eln OP seat's only (uses.op-seat) — terra");
  expect(lintLlmPack(p)).toContain('roles.yaml tiers.hand-hard.no-subscription: step terra runs on the codex subscription — the no-subscription column names codex only on credits');
  p = clone(); col(p, 'review').fallback = ['grok', 'terra'];
  expect(lintLlmPack(p)).toContain("uses.yaml uses.review: terra is the eln OP seat's only (uses.op-seat) — terra");
  p = clone(); Object.assign(col(p, 'review'), { order: ['terra', 'claude-acp'], mix: { terra: 50, 'claude-acp': 50 } });
  expect(lintLlmPack(p)).toContain("uses.yaml uses.review: terra is the eln OP seat's only (uses.op-seat) — terra");
  p = clone(); uses(p).author!.fallback = [{ acp_backend: 'claude', model: 'sonnet' }]; uses(p).judge!.fallback = [];
  expect(lintLlmPack(p)).toEqual(['roles.yaml tiers (author): first model acp-claude-opus=opus differs from uses.yaml author.fallback[0] claude/sonnet']);
  // the loop voice is the one exception (대표 11:5x) — terra there is not refused
  p = clone(); uses(p)['loop-voice']!.fallback = ['route:terra-team'];
  expect(lintLlmPack(p).filter(e => e.includes('terra'))).toEqual([]);
  p = clone(); (p.hands.active_pool as Record<string, unknown>).paced = false; (p.hands as { active_pool: { models: Record<string, number> } }).active_pool.models = { grok: 1, 'or-glm': 2 };
  expect(lintLlmPack(p)).toContain('hands.yaml active_pool: model caps must cover size (size 44 · caps 3)');
  expect(lintLlmPack(clone())).toEqual([]);
});

test('loop-voice grades lint: super starting with grok = a policy value (no warning · CEO 12-01 23:1x) · unknown grade · unknown route', () => {
  let p = clone(); ((uses(p)['loop-voice']!.grades as Record<string, string[]>).super = ['route:grok', 'route:claude-acp']);
  expect(lintLlmPack(p).filter(e => e.includes('loop-voice.grades.super'))).toEqual([]);
  // the agent → grade table is roles.yaml now (a loop tier names its voice grade)
  p = clone(); ((p.roles as { tiers: Record<string, Record<string, unknown>> }).tiers['loop-super']!.voice_grade = 'ultra');
  expect(lintLlmPack(p)).toContain('roles.yaml tiers.loop-super.subscription: no column from uses.yaml loop-voice.grades.ultra');
  p = clone(); (uses(p)['loop-voice']!.grades as Record<string, string[]>).base = ['route:nowhere'];
  expect(lintLlmPack(p)).toContain('uses.yaml uses.loop-voice.grades.base: step route:nowhere does not resolve (route:<id> of the LLM routes)');
});
