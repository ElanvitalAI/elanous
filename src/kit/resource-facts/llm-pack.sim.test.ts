// LLM-ROUTING-POLICY-PACK sim (대표 12-01 08:0x «구현») — seed 1~5 × two engines over the shipped pack graphs/policies/llm/:
//   engine A = the pack walker (kit/resource-facts/llm-pack-lint walkUse · agyGroupBlocked · runtimeRouteOf)
//   engine B = the consumers' own kits on the pack's views (kit/review-mix decideReviewer · kit/dispatch pickWorker · kit/authoring-llm
//              parseAuthoringPolicy order)
// Scenes (synthetic events — done-when by synthesis): ① every codex subscription window at the floor → authoring pays codex credits ·
// ② a hard cell → a Claude Code hand (HAND-CC) · ③ a medium cell → an agy hand (HAND-AGY) · ④ reviews spread over Claude ACP · Gemini
// ACP · agy Claude (12-09) · ⑤ the agy gemini group's 5-hour window at its floor → the next fallback (author → Claude ACP · review → Claude ACP).
// Expectations are literals, independent of the product code.
import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { parseAuthoringPolicy } from '../authoring-llm/index.js';
import { loadDispatchPolicy, pickWorker } from '../dispatch/index.js';
import { decideReviewer, parseReviewMixPolicy, type ReviewSignals } from '../review-mix/index.js';
import { composeAuthoring, composeReviewMix, pausedKinds, readLlmPackRaw, runtimeRouteOf, type LlmPackRaw } from './llm-pack.js';
import { agyGroupBlocked, walkUse, type UseStep } from './llm-pack-lint.js';

const PACK = join(resolve(import.meta.dir, '../../..'), 'graphs', 'policies', 'llm');
const pack = (): LlmPackRaw => readLlmPackRaw(PACK).raw!;
function rng(seed: number): () => number { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const NOW = Date.parse('2026-12-01T09:00:00+09:00'); // before the codex reset (12-02 16:00 KST)
const CLAUDE_OK = { account: 'third', home: '/h/.claude-third', looked: [], unmeasured: false } as const;
const signals = (over: Partial<ReviewSignals> = {}): ReviewSignals => ({ codexLevel: 'L3', claude: CLAUDE_OK, grokUsable: false, weeklyUsableAt: () => false, geminiBlocked: null, ...over });

/** The seeded world: codex window use (≥ the floor = full) · the agy gemini 5h use · a hard / medium cell · 40 PR numbers. */
function world(seed: number) {
  const r = rng(seed);
  const codexUsed = 1 + Math.floor(r() * 3) / 100;             // 100 %‥102 % — every codex window at its floor
  const creditsLeft = 5000 + Math.floor(r() * 20000);           // above the 2000 credit floor
  const gemini5h = 0.95 + Math.floor(r() * 5) / 100;            // 95 %‥99 % — at/over the 0.95 stop
  const hot = ['src/els/server.ts', 'src/land-graph/a.ts', 'src/tui/entry.ts'][Math.floor(r() * 3)]!;
  const firstPr = 41000 + Math.floor(r() * 500);
  return { codexUsed, creditsLeft, gemini5h, hard: { id: `SIM-HARD-${seed}`, paths: [hot] }, medium: { id: `SIM-${seed}-RED`, paths: [`src/kit/x${seed}.ts`] }, prs: Array.from({ length: 40 }, (_, i) => firstPr + i) };
}

/** engine A's world rule: a step is out when its payer is out in the world. */
const outIn = (p: LlmPackRaw, w: ReturnType<typeof world>, extra: { geminiOut?: boolean } = {}) => (s: UseStep): string | null => {
  if (s.payer === 'openai-codex' && !s.credits) return w.codexUsed >= 1 ? `codex window ${Math.round(w.codexUsed * 100)}%` : null;
  if (s.payer === 'openai-codex' && s.credits) return w.creditsLeft <= 2000 ? 'credit floor' : null;
  if (s.payer === 'agy:gemini') return extra.geminiOut ? agyGroupBlocked(p, 'gemini', { five_hour: w.gemini5h }) : null;
  return null;
};

describe('LLM routing policy pack sim (seed 1~5 · two engines)', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} — engine A (pack walker)`, () => {
      const p = pack(); const w = world(seed);
      // ① TERRA-OP-ONLY (대표 12-01 11:3x): authoring makes no codex call at all — Claude ACP first, credits or not
      const a1 = walkUse(p, 'author', outIn(p, w));
      expect(a1.picked?.id).toBe('acp:claude/opus');
      expect(a1.picked?.credits).toBe(false);
      expect(a1.trail).toEqual([]);
      expect(walkUse(p, 'author', outIn(p, { ...w, creditsLeft: 1500 }, { geminiOut: true })).picked?.id).toBe('acp:claude/opus');
      // ② ③ the runtime rows: hard → claude-hand first · medium → hand-tab (OpenRouter · 대표 12-01 17:0x) first · no paused kind
      // (the 12-01 codex-hand pause row was removed by #42269 on 12-03 — codex hands reopened)
      const r = runtimeRouteOf(p);
      const paused = pausedKinds(r, NOW);
      expect(paused).toEqual([]);
      expect(r.tiers.hard!.filter(k => !paused.includes(k))[0]).toBe('claude-hand');
      expect(r.tiers.medium!.filter(k => !paused.includes(k))[0]).toBe('hand-tab');
      // ④ review mix — three live reviewers since agy Claude joined (대표 12-09 08:0x «리뷰어에 agy neon · agy Claude 추가»)
      // ROLE-MODEL-TIERS-MIX: the review mix is derived from roles.yaml (no-subscription column = the test universe's phase)
      const mix = composeReviewMix(p).review_mix as Record<string, number>;
      const live = Object.entries(mix).filter(([, v]) => v > 0).map(([k]) => k);
      expect(live).toEqual(['claude-acp', 'gemini-acp', 'agy-claude']);
    });

    test(`seed ${seed} — engine B (consumer kits on the pack views)`, () => {
      const p = pack(); const w = world(seed);
      // ① ⑤ the authoring kit's own order after codex credits: agy Gemini, then Claude ACP
      const author = parseAuthoringPolicy(composeAuthoring(p));
      expect(author.primary).toBe('acp');
      expect(author.fallback.map(f => `${f.acpBackend}/${f.model}`)).toEqual(['claude/opus', 'agy/gemini-4-carbon-high']);
      // ② ③ DSP: a hard cell → the idle Claude hand · a medium cell → the idle eln hand tab (OpenRouter) · a lone codex hand takes the cell (no pause since #42269)
      const { policy, errors } = loadDispatchPolicy();
      expect(errors).toEqual([]);
      const idle = [{ seat: 'HAND-CX-1', kind: 'codex-hand' }, { seat: 'HAND-03', kind: 'hand-tab' }, { seat: 'HAND-AGY-1', kind: 'agy-hand' }, { seat: 'HAND-CC-1', kind: 'claude-hand' }];
      expect(pickWorker(w.hard, idle, policy!, ['code'], NOW)).toMatchObject({ seat: 'HAND-CC-1', kind: 'claude-hand', tier: 'hard' });
      expect(pickWorker(w.medium, idle, policy!, ['code'], NOW)).toMatchObject({ seat: 'HAND-03', kind: 'hand-tab', tier: 'medium' });
      // codex hands reopened (#42269 · 12-03): a lone idle codex hand now takes the hard cell instead of routing to GUARDIAN
      expect(pickWorker(w.hard, [idle[0]!], policy!, ['code'], NOW)).toMatchObject({ seat: 'HAND-CX-1', kind: 'codex-hand', tier: 'hard' });
      // ④ the review kit: 40 consecutive PRs spread over the three live reviewers (none starved) · every re-review keeps its reviewer
      const review = parseReviewMixPolicy(composeReviewMix(p));
      const picks = w.prs.map(pr => decideReviewer({ pr, policy: review, signals: signals() }).reviewer);
      for (const r of ['claude-acp', 'gemini-acp', 'agy-claude']) expect(picks.filter(x => x === r).length).toBeGreaterThanOrEqual(8);
      expect(picks.filter(x => x === 'claude-acp' || x === 'gemini-acp' || x === 'agy-claude').length).toBe(40);
      expect(w.prs.map(pr => decideReviewer({ pr, policy: review, signals: signals() }).reviewer)).toEqual(picks);
      // ⑤ agy gemini 5h at its floor → every PR to the Claude family (Claude ACP · agy Claude) · both out → grok/terra out too → none (waiver path) · never GLM
      const gemOut = agyGroupBlocked(p, 'gemini', { five_hour: w.gemini5h });
      expect(gemOut).not.toBeNull();
      expect(new Set(w.prs.map(pr => decideReviewer({ pr, policy: review, signals: signals({ geminiBlocked: gemOut }) }).reviewer))).toEqual(new Set(['claude-acp', 'agy-claude']));
      const none = decideReviewer({ pr: w.prs[0]!, policy: review, signals: signals({ geminiBlocked: gemOut, claude: { account: null, home: null, looked: [], unmeasured: false }, failing: { 'agy-claude': 'sim: agy Claude group out too' } }) });
      expect(none.reviewer).toBeNull();
      expect(none.order).toEqual([]);
    });
  }
});
