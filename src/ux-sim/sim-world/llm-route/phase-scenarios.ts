// Isolated guardian-phase simulation: fixture policy, fake usage and memory-only ports; no live provider calls.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { decidedCreditAccounts, latestState, llmAccountDecision, readLlmPolicyEvents, resetAppliedBeats, resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { setOverride } from '../../../kit/resource-facts/llm-override.js';
import { nextLevel } from '../../../guardian-agent/fuel-phase.js';
import { runFuelPhase, type FuelPhasePorts, type PhaseCard } from '../../../guardian-agent/fuel-phase-run.js';

const rng = (seed: number) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const equal = (name: string, got: unknown, want: unknown) => JSON.stringify(got) === JSON.stringify(want) ? null : `${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`;
const ENV = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;

function withWorld(check: (w: ReturnType<typeof world>) => string | null): string | null {
  const saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]));
  const dir = mkdtempSync(join(tmpdir(), 'llm-phase-sim-'));
  try {
    writeFileSync(join(dir, 'pack.yaml'), llmAccountsViewYaml());
    process.env.LLM_ACCOUNT_POLICY_PACK = join(dir, 'pack.yaml');
    process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(dir, 'overlay.yaml');
    process.env.RESOURCE_FACTS_LEDGER = join(dir, 'events.jsonl');
    process.env.ELANOUS_STATE_DIR = join(dir, 'state');
    resetLlmAccountPackCache(); resetLlmDecisionCache(); resetAppliedBeats();
    return check(world());
  } finally {
    for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    resetLlmAccountPackCache(); resetLlmDecisionCache(); resetAppliedBeats();
    rmSync(dir, { recursive: true, force: true });
  }
}
function world() {
  const base = Date.now(); const day = new Date(base).toISOString().slice(0, 10);
  const w = {
    used: { team: 10, third: 10, fourth: 10, default: 10 } as Record<string, number>, balance: 30_000,
    sent: {} as Record<string, string>, cards: [] as PhaseCard[],
    tick(min: number) {
      const ports: FuelPhasePorts = {
        now: new Date(base + min * 60_000), day, sent: { ...w.sent }, mark: (k, v) => { w.sent[k] = v; },
        usage: () => Object.entries(w.used).map(([account, usedPercent]) => ({ provider: 'codex', account, usedPercent, status: 'ok' as const })),
        credits: () => ({ 'openai-codex:default': w.balance }), maintenance: () => false,
        raise: card => { w.cards.push(card); return `fake-${w.cards.length}`; }, crownApproves: () => false,
        decided: () => null, journal: () => {},
      };
      resetLlmDecisionCache(); runFuelPhase(ports); resetLlmDecisionCache();
      return latestState(readLlmPolicyEvents().events)?.phase ?? 'normal';
    },
  }; return w;
}
export function phaseDwell(seed: number): string | null {
  const r = rng(seed), wm = { L1: { below: 30, exitAt: 35 }, L2: { below: 10, exitAt: 15 }, L3: { below: null, exitAt: 5 } };
  let prev: ReturnType<typeof nextLevel> | undefined; const moves: number[] = [];
  for (let m = 0; m <= 240; m += 2) {
    const next = nextLevel(prev, 32 + (r() * 2 - 1) * 10, false, wm, 15 * 60_000, new Date(1_800_000_000_000 + m * 60_000));
    if (prev && next.level !== prev.level) moves.push(m); prev = next;
  }
  return moves.some(m => moves.filter(x => x > m - 15 && x <= m).length > 1) ? `more than one transition within 15 minutes: ${moves}` : null;
}
export function phaseLadder(seed: number): string | null {
  return withWorld(w => {
    const phases = [w.tick(0)]; const order = rng(seed)() < 0.5 ? ['team', 'third'] : ['third', 'team'];
    w.used.fourth = 100;
    w.used[order[0]!] = 100; phases.push(w.tick(2)); w.used[order[1]!] = 100; phases.push(w.tick(4));
    w.used.default = 100; phases.push(w.tick(6)); w.balance = 0; phases.push(w.tick(10));
    w.used = { team: 0, third: 0, fourth: 0, default: 0 }; w.balance = 40_000; w.tick(12); w.tick(40); phases.push(w.tick(60));
    return equal('phase ladder', phases, ['normal', 'normal', 'subscription-tight', 'credits-default', 'fallback-openrouter', 'normal']);
  });
}
export function phaseCeoOverride(_seed: number): string | null {
  return withWorld(w => {
    w.used = { team: 100, third: 100, fourth: 100, default: 100 };
    const phase = w.tick(0); const before = decidedCreditAccounts('openai-codex');
    const override = setOverride({ by: 'CEO', scope: '*', action: 'credits_deny', why: 'no credits today', until: '1h', ref: 'synthetic-crown', now: new Date(), crownApproves: ref => ref === 'synthetic-crown' });
    if (!('event' in override)) return `synthetic override rejected: ${override.error}`;
    const afterPhase = w.tick(2); const after = decidedCreditAccounts('openai-codex');
    const layer = llmAccountDecision().accounts.find(a => a.account === 'default')?.credits.winner?.layer;
    return equal('CEO override', [phase, before, afterPhase, after, layer], ['credits-default', ['default'], 'credits-default', [], 'CEO']);
  });
}
