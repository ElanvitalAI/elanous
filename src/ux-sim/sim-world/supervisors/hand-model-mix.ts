// SIM-WORLD supervisors · HAND-MODEL-MIX (대표 11-30 08:0x «손탭은 glm · glm flash 까지 섞어 모델을 다양하게 · codex 구독을 아껴야 ·
// 난이도별로 배정»). The shipped pack (graphs/policies/llm-accounts.yaml hand_models) over the product's claim door
// (seat/model-by-difficulty claimModelDirective — called by the one claim row every door shares in steward/space/work-next-cli:
// CLI · TUI knock · claim-for), the
// product's directive apply (seat/model-by-difficulty applySeatModelDirective — the hand's next turn, same session) and the
// product's work-event fold (fed-state/work-event — the claim fingerprint). Only the outside is faked: clock · the status-line
// usage snapshot · the three cells · the sessions.
//   N  normal budget       — easy docs → glm/glm-5.3-flash · medium security-4 → glm/glm-5.3 · hard hot file → openai-codex/gpt-6.1-terra
//   C  codex L3 (all 100%) — easy flash · medium glm · hard → glm/glm-5.3 with a note (the next step) · the tier stays «hard»
//   Z  zai at its cap      — easy → openrouter/z-ai/glm-5.3-flash (paid · easy lists no codex) · medium → openrouter/z-ai/glm-5.3
//                            (codex 보호: protect_subscription walks codex last in easy · medium) · hard terra (not protected)
//   ZC zai ⊕ codex full    — easy → OpenRouter flash · medium · hard → openrouter/z-ai/glm-5.3
//   each phase: the directive file names the cell's tier · the same session switches at its next turn · the claim event carries
//   runtime eln ⊕ model <provider>/<model> · review picks (every tier) never GLM.
// Literal expectations (OPS-RULES 11) · placeholder seats only · LLM 0 · no ssh · no mail. Seeds move only the usage noise.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Fact } from '../../../fed-state/ledger.js';
import { claimUsage, handUsageEvents, workEventFact } from '../../../fed-state/work-event.js';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { applySeatModelDirective, claimModelDirective, pickHandModel, readSeatModelDirective, usedShareFromSnapshot } from '../../../seat/model-by-difficulty.js';
import type { BoardCell } from '../../../steward/space/work-next.js';
import { clearSessionProvider, getSessionProvider, setSessionProvider } from '../../../tui-client/session-provider.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';

const repo = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const MIN = 60_000; // not-policy: one minute in ms (scenario clock unit)
const T0 = Date.parse('2026-11-30T08:10:00.000Z');
const between = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));

const HANDS = ['HAND-41', 'HAND-42', 'HAND-43'] as const;
/** The three cells of a phase: docs-only (easy) · a security-4 path (medium) · a hot file (hard). */
const cellsOf = (phase: string): BoardCell[] => [
  { id: `DOCS-HMM-${phase}`, title: '대상 경로: docs/handbook/OPERATIONS.md', status: 'yellow', priority: 'P1', updatedAt: '2026-11-30T08:00:00.000Z' },
  { id: `AUTH-HMM-${phase}`, title: '대상 경로: src/oauth/codex-account-store.ts', status: 'yellow', priority: 'P1', updatedAt: '2026-11-30T08:00:00.000Z' },
  { id: `ELS-HMM-${phase}`, title: '대상 경로: src/els/server.ts', status: 'yellow', priority: 'P0', updatedAt: '2026-11-30T08:00:00.000Z' },
];
type Snap = { accounts: { provider: string; account: string; usedPercent: number | null; leftUsd?: number; status: string }[] };
const snapOf = (codex: [number, number, number], zaiWeek: number, orLeft: number): Snap => ({ accounts: [
  // three codex windows (placeholder names — the snapshot reads the best one)
  { provider: 'codex', account: 'acct-1', usedPercent: codex[0], status: 'ok' }, { provider: 'codex', account: 'acct-2', usedPercent: codex[1], status: 'ok' },
  { provider: 'codex', account: 'acct-3', usedPercent: codex[2], status: 'ok' },
  { provider: 'zai', account: '5h', usedPercent: 0, status: 'ok' }, { provider: 'zai', account: 'week', usedPercent: zaiWeek, status: 'ok' },
  { provider: 'openrouter', account: 'credits', usedPercent: null, leftUsd: orLeft, status: 'ok' },
] });
// the pack's credit route decides codex credits live; the scene pins «no codex credits» so OpenRouter is the only paid path
const noCodexCredits = { creditsAllowed: (payer: string) => payer === 'openrouter' };

/** Hermetic pack: the shipped llm-accounts.yaml, no live overlay, an empty ledger, a scratch state dir. */
function packEnv(dir: string): () => void {
  const keys = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]] as const));
  mkdirSync(join(dir, 'policy'), { recursive: true });
  writeFileSync(join(dir, 'policy', 'pack.yaml'), llmAccountsViewYaml());
  writeFileSync(join(dir, 'policy', 'overlay.yaml'), '');
  process.env.LLM_ACCOUNT_POLICY_PACK = join(dir, 'policy', 'pack.yaml'); process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(dir, 'policy', 'overlay.yaml');
  process.env.RESOURCE_FACTS_LEDGER = join(dir, 'policy', 'events.jsonl'); process.env.ELANOUS_STATE_DIR = join(dir, 'elanous-state');
  resetLlmAccountPackCache(); resetLlmDecisionCache();
  return () => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } resetLlmAccountPackCache(); resetLlmDecisionCache(); };
}

async function mix(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = mkdtempSync(join(tmpdir(), 'sim-hand-model-mix-'));
  const restore = packEnv(dir);
  const root = join(dir, 'instance');
  const sessions = HANDS.map((h) => `sess-hmm-${h}-${ctx.seed}-${ctx.engine}`);
  try {
    const low = (): [number, number, number] => [between(ctx.random, 5, 60), between(ctx.random, 1, 40), between(ctx.random, 10, 80)];
    const full = (): [number, number, number] => [100, 100, 100];
    const zaiOk = between(ctx.random, 5, 60); const zaiCap = between(ctx.random, 95, 100); const orLeft = between(ctx.random, 50, 900);
    const phases: { id: string; snap: Snap; want: [string, string, string]; hardNote?: string }[] = [
      { id: 'N', snap: snapOf(low(), zaiOk, orLeft), want: ['glm/glm-5.3-flash', 'glm/glm-5.3', 'openai-codex/gpt-6.1-terra'] },
      { id: 'C', snap: snapOf(full(), zaiOk, orLeft), want: ['glm/glm-5.3-flash', 'glm/glm-5.3', 'glm/glm-5.3'], hardNote: 'budget: openai-codex at 100% (cap 95%) → glm/glm-5.3 (subscription headroom)' },
      { id: 'Z', snap: snapOf(low(), zaiCap, orLeft), want: ['openrouter/z-ai/glm-5.3-flash', 'openrouter/z-ai/glm-5.3', 'openai-codex/gpt-6.1-terra'] },
      { id: 'ZC', snap: snapOf(full(), zaiCap, orLeft), want: ['openrouter/z-ai/glm-5.3-flash', 'openrouter/z-ai/glm-5.3', 'openrouter/z-ai/glm-5.3'] },
    ];
    // every hand starts on codex luna (the pre-mix default) — the claim moves it
    for (const sid of sessions) setSessionProvider(sid, { provider: 'openai-codex', model: 'gpt-6-luna' } as Parameters<typeof setSessionProvider>[1]);
    const lastAt: (string | null)[] = [null, null, null];
    const facts: Fact[] = [];
    let now = T0;
    for (const ph of phases) {
      now += 2 * MIN;
      const share = (p: string) => usedShareFromSnapshot(ph.snap, p);
      const cells = cellsOf(ph.id);
      const got: string[] = []; const tiers: string[] = [];
      for (const [i, seat] of HANDS.entries()) {
        const cell = cells[i]!;
        // the claim row (the door every `work next` path shares) — directive ⊕ fingerprint model
        const r = claimModelDirective(seat, cell.id, cell, { root, usedShare: share, priorAttempts: () => 0, pick: noCodexCredits, now: new Date(now), by: 'sim' });
        if (!r?.model) return fail(`${ph.id}-no-model`, { seat, cell: cell.id, r });
        got.push(r.model);
        const d = readSeatModelDirective(root, seat);
        tiers.push(`${d?.cell}:${d?.tier}`);
        if (i === 2 && ph.hardNote && d?.note !== ph.hardNote) return fail(`${ph.id}-hard-note`, d?.note ?? null);
        // the hand's next turn: the same session switches (no relaunch), once
        const sel = (id: string, x: { provider: string; model: string }) => setSessionProvider(id, x as Parameters<typeof setSessionProvider>[1]);
        const applied = applySeatModelDirective({ root, seat, sessionId: sessions[i]!, lastAppliedAt: lastAt[i]!, select: sel, clear: clearSessionProvider });
        if (!applied) return fail(`${ph.id}-not-applied`, seat);
        lastAt[i] = applied.at;
        if (applySeatModelDirective({ root, seat, sessionId: sessions[i]!, lastAppliedAt: lastAt[i]!, select: sel, clear: clearSessionProvider }) !== null) return fail(`${ph.id}-applied-twice`, seat);
        const s = getSessionProvider(sessions[i]!);
        if (`${s?.provider}/${s?.model}` !== r.model) return fail(`${ph.id}-session`, { seat, session: s, want: r.model });
        facts.push({ ...workEventFact({ seat, cell: cell.id, event: 'claimed', source: 'work-next', ...claimUsage({ outcome: 'claimed', cell: cell.id, from: 'TC' }, { runtime: 'eln', model: r.model }) }), ts: new Date(now).toISOString() } as Fact);
      }
      ctx.recorder.event('hand-model-mix:phase', { phase: ph.id, models: got, tiers });
      if (got.join(',') !== ph.want.join(',')) return fail(`${ph.id}-models`, { got, want: ph.want });
      if (tiers.join(',') !== `DOCS-HMM-${ph.id}:easy,AUTH-HMM-${ph.id}:medium,ELS-HMM-${ph.id}:hard`) return fail(`${ph.id}-tiers`, tiers);
      // ⑤ review never GLM — whatever this phase's budget (every tier · zai and OpenRouter rows)
      const review = (['hard', 'medium', 'easy'] as const).map((t) => pickHandModel(t, share, { use: 'review', ...noCodexCredits }));
      if (review.some((m) => (m.model ?? '').includes('glm'))) return fail(`${ph.id}-review-glm`, review.map((m) => m.model ?? 'none'));
    }
    // the fingerprint: 12 claim events, each with runtime eln and the model the hand ran
    const ev = handUsageEvents(facts).map((e) => `${e.seat} ${e.cell} ${e.event} ${e.runtime} ${e.model} ${e.coordinator}`);
    const want = phases.flatMap((ph) => cellsOf(ph.id).map((c, i) => `${HANDS[i]} ${c.id} claimed eln ${ph.want[i]} TC`));
    if (ev.join('|') !== want.join('|')) return fail('P-fingerprint', { ev, want });
    return { ok: true };
  } finally {
    for (const sid of sessions) clearSessionProvider(sid);
    restore();
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'HAND-MODEL-MIX', title: 'hand model by difficulty over the shipped hand_models: easy → glm flash · medium → glm · hard → terra · codex L3 → glm (next step) · zai cap → OpenRouter (easy) / codex subscription first (medium) · the claim row writes the directive, the same session switches, the claim fingerprint carries the model · review never GLM', run: mix },
];
