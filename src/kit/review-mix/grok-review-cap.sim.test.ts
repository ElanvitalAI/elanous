// REVIEW-MIX-GROK-WHEN-BOTH-BLOCKED (12-13 · terra r1–r4 must-fix): only the EXTERNAL stores are synthetic — the grok quota store
// (usage-store verdict · account-facts rows · account cap) and the guardian's phase ledger (resource-facts/llm-subscription-phase.json
// in the test state root, read by the real phase judge ⊕ hold). Nothing is injected into the decision: the live decision loads
// roles.yaml ⊕ review.yaml itself (loadReviewMixPolicy → llmPackView → currentSubscriptionPhase), applies the shipped grok cap
// itself, and the placement scene runs the batch entry placeSelfReview with the decision reviewBrainRequest builds from the shipped
// pack and the live port livePlacementDeps(...).reviewerBlocked — so a broken policy load, cap or callback wiring fails here.
import { afterAll, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { reviewBrainRequest, type PlacedReviewBrain } from '../../agent-substrate/review-brain-placement.js';
import { livePlacementDeps, loadReviewPlacementPolicy, placeSelfReview, type PlacementRunDeps } from '../../agent-substrate/review-placement.js';
import type { BrainChoice } from '../brain-door/door.js';
import { phaseStatePath, resetPhaseMemo, type SubscriptionPhase } from '../resource-facts/llm-roles.js';
import { grokUsageToCreditAxis, grokUsageToSubscriptionAxis, parseGrokBilling } from '../../grok/usage.js';
import { LLM_USAGE_REFRESH_MS, llmUsageSnapshotFromReport } from '../../statusline/sources/llm-usage.js';
import { capOf } from '../resource-facts/index.js';
import { loadReviewMixPolicy } from './index.js';
import { grokReviewUsable, liveReviewDecision, resetReviewSignalsMemo, type GrokQuotaIo } from './live.js';
import { pinFixedReviewColumn } from './fixed-column.fixture.js';
// The review decision is limited by both shipped ceilings.
const ACCOUNT_GROK_CAP = (parseYaml(readFileSync(join(import.meta.dir, '../../../graphs/policies/llm/accounts.yaml'), 'utf8')) as { providers: { grok: { weekly_cap_percent: number } } }).providers.grok.weekly_cap_percent;
const REVIEW_GROK_CAP = (parseYaml(readFileSync(join(import.meta.dir, '../../../graphs/policies/llm/review.yaml'), 'utf8')) as { review: { blocked: { grok: { weekly_cap_percent: number } } } }).review.blocked.grok.weekly_cap_percent;
const SHIPPED_GROK_CAP = Math.min(ACCOUNT_GROK_CAP, REVIEW_GROK_CAP);
// REVIEW-SUPPLY-ADAPTIVE: these scenes test the decision logic over the fixed 12-13 column (kit/review-mix/fixed-column.fixture).
const restoreFixedReviewColumn = pinFixedReviewColumn();
afterAll(restoreFixedReviewColumn);

// This file's own state root: the phase ledger and the review ledgers live under it — never the process's shared state root
// (a scene must not overwrite a ledger it did not create) · the env is restored after the file.
const root = mkdtempSync(join(tmpdir(), 'review-grok-cap-'));
const prevStateDir = process.env.ELANOUS_STATE_DIR;
process.env.ELANOUS_STATE_DIR = root;
afterAll(() => {
  if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevStateDir;
  resetPhaseMemo();
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => { resetPhaseMemo(); resetReviewSignalsMemo(); });

/** The grok quota store (the only reviewer-side store faked): `used` = the account-facts weekly %, null = no row (unmeasured). */
const store = (used: number | null, cached: 'usable' | 'exhausted' | 'unknown' = 'usable'): GrokQuotaIo => ({
  cached: () => cached, accountCapPercent: () => SHIPPED_GROK_CAP,
  rows: () => used === null ? [] : [{ provider: 'grok', usedPercent: used, status: 'ok' }],
});
/** The guardian's phase ledger, held «now» — the real judge keeps it (min_hold_min) and the pack view follows it. */
const pinPhase = (phase: SubscriptionPhase) => {
  const stateRoot = elanousStateRoot();
  if (resolve(stateRoot) !== resolve(root)) throw new Error(`scene state root ${stateRoot} is not this file's ${root} — refusing to write a phase ledger`);
  const p = phaseStatePath(stateRoot);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ phase, since: new Date().toISOString(), why: 'scene: guardian phase ledger' }));
  resetPhaseMemo();
};
// The world: agy weekly out · codex open (`codex` = its level) · Claude ACP signed in or not (`claude`). Policy / grokUsable / failing
// are NOT injected. REVIEW-MIX-CLAUDE-ACP-BACK (12-13): grok is the last fallback again — it runs only when terra and Claude ACP are out.
const decide = (pr: number, quota: GrokQuotaIo, authorFamilies?: readonly string[], w: { claude?: boolean; codex?: 'L0' | 'L3' } = {}) => {
  resetReviewSignalsMemo();
  const d = liveReviewDecision(pr, { stateRoot: root, grokQuota: quota, codexLevel: () => w.codex ?? 'L0', geminiBlocked: () => 'agy weekly 100 %',
    loggedIn: () => w.claude ?? false, probe: () => null, ...(authorFamilies ? { authorFamilies } : {}) });
  console.log(`[scene] ${d.line}`);
  return d;
};

test('policy load: the live pack view carries the shipped grok cap · subscription column = terra 50 : agy 50 ⇢ grok (CLAUDE-OFF-PAID-CREDITS 12-13)', () => {
  pinPhase('subscription');
  const p = loadReviewMixPolicy();
  expect(p.grokCapPercent).toBe(SHIPPED_GROK_CAP);
  expect([p.mix.terra, p.mix['claude-acp'], p.mix['gemini-acp'], p.mix.grok ?? 0]).toEqual([50, 0, 50, 0]);
  expect(p.whenBlocked).toEqual(['grok']);
  pinPhase('no-subscription');
  const n = loadReviewMixPolicy();
  expect(n.grokCapPercent).toBe(SHIPPED_GROK_CAP);
  expect([n.mix['claude-acp'], n.mix['gemini-acp'], n.mix.grok ?? 0]).toEqual([0, 100, 0]);
});

test('subscription phase · live decision: odd PR → agy slot (agy out here → terra) · even PR → terra · signed-in Claude is never picked · both out → grok under the cap only', () => {
  pinPhase('subscription');
  // CLAUDE-OFF-PAID-CREDITS (대표 12-13 14:0x): claude-acp weight 0 — a signed-in Claude never reviews; the agy slot (out in this world) → terra
  expect(decide(46007, store(SHIPPED_GROK_CAP - 1), undefined, { claude: true }).reviewer).toBe('terra');
  expect(decide(46007, store(SHIPPED_GROK_CAP - 1), undefined, { claude: true }).reviewer).toBe('terra');   // the same PR's re-review keeps its reviewer
  expect(decide(46006, store(SHIPPED_GROK_CAP - 1), undefined, { claude: true }).reviewer).toBe('terra');
  expect(decide(46007, store(SHIPPED_GROK_CAP - 1)).reviewer).toBe('terra');
  // terra (codex L3) and Claude ACP out, agy out → grok under the cap · at the cap / unmeasured / exhausted → none (waiver path)
  expect(decide(46006, store(SHIPPED_GROK_CAP - 1), undefined, { codex: 'L3' }).reviewer).toBe('grok');
  for (const q of [store(SHIPPED_GROK_CAP), store(null), store(SHIPPED_GROK_CAP + 5, 'usable'), store(10, 'exhausted')]) {
    const d = decide(46006, q, undefined, { codex: 'L3' });
    expect(d.reviewer).toBeNull();
    expect(d.blocked.grok).toContain('grok usage');
  }
  // a codex-authored PR on the terra slot → agy is out here → grok (independence: terra = codex) — never claude-acp
  expect(decide(46006, store(SHIPPED_GROK_CAP - 1), ['codex'], { claude: true }).reviewer).toBe('grok');
});

test('no-subscription phase · live decision: Claude ACP and agy both out → grok under the cap · none at the cap', () => {
  pinPhase('no-subscription');
  for (const pr of [46006, 46007]) {
    expect(decide(pr, store(SHIPPED_GROK_CAP - 1)).reviewer).toBe('grok');
    expect(decide(pr, store(SHIPPED_GROK_CAP)).reviewer).toBeNull();
  }
});

test('placement entry placeSelfReview: a named grok runs under the cap · moves to the mix at the cap / unmeasured (live reviewerBlocked port)', async () => {
  pinPhase('subscription');                                          // explicit — never the previous scene's phase
  const policy = loadReviewPlacementPolicy();
  const ok = (host: string, reviewer: string): BrainChoice => ({ ok: true, role: 'review', host, id: `${reviewer}-default`, provider: reviewer,
    model: reviewer, billing: 'subscription' as never, account: 'default', why: 'scene', skipped: [], failoverLeft: 0 });
  const place = async (quota: GrokQuotaIo) => {
    // REVIEW-MIX-CLAUDE-ACP-BACK: grok is no weighted slot any more — the caller names it (`--acp --acp-backend grok`)
    const { brain } = reviewBrainRequest(46007, { acp: true, acpBackend: 'grok' }, {});
    expect(brain?.reviewer).toBe('grok');
    expect(brain?.decision.primary).toBe('gemini-acp');            // the shipped pack's subscription column: odd PR = agy's slot (CLAUDE-OFF-PAID-CREDITS)
    const live = livePlacementDeps(root, { grokQuota: quota });
    const events: string[] = [];
    const ran: string[] = [];
    // transport only (ssh · files · hosts) is synthetic — the reviewer gate is the live port
    const d: PlacementRunDeps = {
      ssh: () => ({ rc: 0 }), localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
      mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'scene', hosts: () => ({ localCap: null, hosts: [] }),
      sleep: () => {}, now: () => 0, log: (e, data) => { events.push(`${e}${data.fallback ? `: ${String(data.fallback)}` : ''}`); },
      brainChoices: () => ok, reviewerBlocked: live.reviewerBlocked!,
    };
    const rc = await placeSelfReview({ localHost: 'scene', reviewArgv: ['46007'], prArgs: ['46007'], env: {}, policy, brain: brain!,
      runLocal: async (b: PlacedReviewBrain) => { ran.push(b.reviewer); return { failed: 0, results: [{ reviewed: true }] }; } }, d);
    console.log(`[scene] placement ran ${ran.join(' → ')} · ${events.join(' | ')}`);
    return { rc, ran, events };
  };
  const under = await place(store(SHIPPED_GROK_CAP - 1));
  expect(under).toMatchObject({ rc: 0, ran: ['grok'] });
  for (const q of [store(SHIPPED_GROK_CAP), store(null, 'unknown')]) {
    const over = await place(q);
    expect(over.rc).toBe(0);
    expect(over.ran).toEqual(['gemini-acp']);                    // the mix's own slot for the odd PR (agy · CLAUDE-OFF-PAID-CREDITS)
  }
});

test('a confirmed weekly reset admits Grok fallback until the first refresh', () => {
  pinPhase('subscription');
  const now = Date.now();
  const reset = new Date(now).toISOString();
  const usage = parseGrokBilling({
    currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: reset, end: '2099-01-01T00:00:00Z' },
  })!;
  const snapshot = llmUsageSnapshotFromReport({
    accountCounts: { grok: 1, codex: 0, openrouter: 0 },
    rows: [{
      provider: 'grok', accountName: 'default', accountCount: 1, soleAccount: true,
      credits: grokUsageToCreditAxis(usage), subscription: grokUsageToSubscriptionAxis(usage),
      resetCredits: { status: 'not-applicable' },
    }],
  }, now);
  const d = decide(46006, {
    cached: () => 'unknown', rows: () => snapshot.accounts, accountCapPercent: () => capOf('grokWeeklyExhaustedPercent'),
  }, undefined, { codex: 'L3' });
  expect(d.reviewer).toBe('grok');
  expect(snapshot.accounts[0]?.usedPercent).toBeNull();
  const verdict = {
    cached: 'unknown' as const, rows: snapshot.accounts,
    accountCapPercent: capOf('grokWeeklyExhaustedPercent'), reviewCapPercent: loadReviewMixPolicy().grokCapPercent!,
  };
  expect(grokReviewUsable({ ...verdict, now: now + LLM_USAGE_REFRESH_MS })).toBe(false);
  expect(grokReviewUsable({ ...verdict, cached: 'exhausted', now })).toBe(false);
});

test('review policy ships the independent Grok ceiling', () => {
  expect(loadReviewMixPolicy().grokCapPercent).toBe(70);
});
