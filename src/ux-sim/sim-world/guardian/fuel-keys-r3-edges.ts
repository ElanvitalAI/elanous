// SIM-WORLD guardian · GRD-FUEL-KEYS-R3-EDGES (0.4.5 P1 · #40656 Terra r3 edges):
// Proves all 7 edge fixes in the synthetic test universe across seeds 1..5 × legacy/graph:
//   1. undecodable exp + missing/undecodable last_refresh -> status 'unknown' (never 'ok')
//   2. unrefreshedSoon KPI scoped to codex-home credentials only (excludes non-home rows like grok)
//   3. noModelFallback deletion failure injection -> removed=false, error logged, fuel-no-model case records remove failure
//   4. First candidate usage null -> explicit unknown-usage note (never omitted as headroom)
//   5. NONE scene through real assignment/claim entry point (`claimModelDirective`) -> old directive cleared, default model restored
//   6. tierOfPolicyModel + pickHandModel honor policy-defined model tiers (custom policy models never downgraded to legacy 'easy')
//   7. llm-accounts.yaml / llm/hands.yaml / llm/uses.yaml comments state explicit `none` / `no-directive` (zero «마지막 모델»)
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { credentialEntries, judgeKeys } from '../../../guardian-agent/keys.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { codexAuthMeta, unrefreshedSoon } from '../../../kit/credential-keeper/index.js';
import {
  applySeatModelDirective,
  claimModelDirective,
  CODE_HAND_PLAN,
  noModelFallback,
  pickHandModel,
  readSeatModelDirective,
  tierOfPolicyModel,
  writeSeatModelDirective,
  type HandPlan,
} from '../../../seat/model-by-difficulty.js';
import { clearSessionProvider, getSessionProvider, setSessionProvider } from '../../../tui-client/session-provider.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const T0 = new Date('2026-12-01T03:00:00.000Z');
const oneHourMs = 3_600_000;

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runFuelKeysR3Edges(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `fuel-keys-r3-${ctx.engine}-s${ctx.seed}`);
  mkdirSync(root, { recursive: true });
  const nowMs = T0.getTime();

  // 1) undecodable exp + missing/undecodable last_refresh -> status 'unknown' (never 'ok')
  const metaNull = codexAuthMeta('/sim/garbled-home', () => JSON.stringify({ tokens: { access_token: 'not-a-jwt', refresh_token: 'rt' } }));
  const metaBadDate = codexAuthMeta('/sim/bad-date-home', () => JSON.stringify({ last_refresh: 'invalid-date', tokens: { access_token: 'not-a-jwt', refresh_token: 'rt' } }));
  if (!metaNull || metaNull.expiresAt !== null || metaNull.lastRefresh !== null || !metaBadDate || metaBadDate.expiresAt !== null) {
    return fail('undecodable-meta-parse', { metaNull, metaBadDate });
  }
  const credRows = credentialEntries([
    { provider: 'codex-home:acct-a:/sim/garbled-home', connected: metaNull.connected, expiresAt: metaNull.expiresAt, lastRefresh: metaNull.lastRefresh, home: '/sim/garbled-home', refreshable: true },
    { provider: 'codex-home:acct-b:/sim/bad-date-home', connected: metaBadDate.connected, expiresAt: metaBadDate.expiresAt, lastRefresh: metaBadDate.lastRefresh, home: '/sim/bad-date-home', refreshable: true },
  ], nowMs);
  const keyJudge = judgeKeys(credRows, []);
  if (
    credRows.some(r => r.status !== 'unknown')
    || !keyJudge.value.includes('만료 모름')
    || keyJudge.stale.length !== 0
  ) {
    return fail('undecodable-not-unknown', { statuses: credRows.map(r => [r.id, r.status]), keyJudge });
  }

  // 2) unrefreshedSoon KPI scoped to codex-home credentials only (excludes grok / non-home)
  const soon = unrefreshedSoon([
    { provider: 'codex-home:acct-a:/sim/home-a', home: '/sim/home-a', expiresAt: nowMs + (10 + ctx.seed) * oneHourMs, lastRefresh: null },
    { provider: 'codex-home:acct-b:/sim/home-b', home: '/sim/home-b', expiresAt: nowMs + 72 * oneHourMs, lastRefresh: null },
    { provider: 'grok', home: null, expiresAt: nowMs + 2 * oneHourMs, lastRefresh: null },
    { provider: 'openrouter', expiresAt: nowMs + oneHourMs, lastRefresh: null },
  ], nowMs, 48);
  if (soon.map(c => c.provider).join(',') !== 'codex-home:acct-a:/sim/home-a') {
    return fail('unrefreshed-soon-not-scoped', soon.map(c => c.provider));
  }

  // 3) noModelFallback deletion failure injection -> removed=false, error log + case records remove failure
  const failSeat = `HAND-RMFAIL-S${ctx.seed}`;
  writeSeatModelDirective(root, {
    seat: failSeat,
    cell: 'OLD-RMFAIL',
    tier: 'easy',
    provider: 'openrouter',
    model: 'sim-paid/model-a',
    score: 0,
    reasons: ['docs/tests only'],
    by: 'sim',
    at: new Date(nowMs - 60_000).toISOString(),
  });
  const capturedLogs: Array<{ event: string; data?: Record<string, unknown>; level?: string }> = [];
  const originalLog = debug.log;
  (debug as { log: typeof debug.log }).log = ((cat: string, event: string, data?: Record<string, unknown>, meta?: { level?: string }) => {
    if (cat === 'seat' && event === 'seat.model-directive-cleared') capturedLogs.push({ event, data, level: meta?.level });
  }) as typeof debug.log;
  let removedOnError = true;
  try {
    removedOnError = noModelFallback({
      root,
      seat: failSeat,
      cell: `FAIL-CELL-S${ctx.seed}`,
      note: 'no acceptable model under the budget',
      by: 'sim',
      now: T0,
      remove: () => { throw new Error('EACCES: read-only seat-model dir'); },
    });
  } finally {
    (debug as { log: typeof debug.log }).log = originalLog;
  }
  const failCase = readCases(root, 'fuel-no-model').find(c => c.id === `no-model:${failSeat}`);
  const failWhy = failCase?.history[0]?.why ?? '';
  if (
    removedOnError !== false
    || readSeatModelDirective(root, failSeat) === null
    || capturedLogs.length !== 1
    || capturedLogs[0]?.level !== 'error'
    || !String(capturedLogs[0]?.data?.removeError ?? '').includes('EACCES')
    || !failWhy.includes('remove failed (EACCES')
  ) {
    return fail('no-model-remove-failure-not-handled', { removedOnError, capturedLogs, failCase });
  }

  // 4) First candidate usage null -> explicit unknown-usage note (never undefined)
  const firstNullPick = pickHandModel('medium', () => null, {
    plan: CODE_HAND_PLAN,
    paysBySubscription: (payer) => payer !== 'openrouter',
    creditsAllowed: (payer) => payer === 'openrouter',
  });
  if (
    firstNullPick.none
    || !firstNullPick.note
    || !firstNullPick.note.includes('usage unknown')
  ) {
    return fail('first-candidate-null-note-missing', firstNullPick);
  }

  // 5) NONE scene through REAL assignment/claim entry point (`claimModelDirective`)
  const noneSeat = `HAND-NONE-S${ctx.seed}`;
  const sid = `sess-r3-none-${ctx.engine}-${ctx.seed}`;
  const oldAt = new Date(nowMs - 30 * 60_000).toISOString();
  writeSeatModelDirective(root, {
    seat: noneSeat,
    cell: 'OLD-PAID',
    tier: 'easy',
    provider: 'openrouter',
    model: 'sim-paid/model-a',
    score: 0,
    reasons: ['docs/tests only'],
    by: 'sim',
    at: oldAt,
  });
  const select = (id: string, sel: { provider: string; model: string }) =>
    setSessionProvider(id, sel as Parameters<typeof setSessionProvider>[1]);
  const appliedBefore = applySeatModelDirective({ root, seat: noneSeat, sessionId: sid, lastAppliedAt: null, select, clear: clearSessionProvider });
  const claimOut = claimModelDirective(
    noneSeat,
    `NONE-CELL-S${ctx.seed}`,
    { title: 'docs/a.md' },
    {
      root,
      by: 'sim',
      usedShare: () => 1,
      priorAttempts: () => 0,
      pick: { creditsAllowed: () => false },
      now: T0,
    },
  );
  const appliedAfter = applySeatModelDirective({ root, seat: noneSeat, sessionId: sid, lastAppliedAt: appliedBefore?.at ?? null, select, clear: clearSessionProvider });
  const sessionAfter = getSessionProvider(sid) ?? null;
  const noneCase = readCases(root, 'fuel-no-model').find(c => c.id === `no-model:${noneSeat}`);
  if (
    appliedBefore?.provider !== 'openrouter'
    || !claimOut
    || claimOut.model !== undefined
    || !claimOut.line.includes('no acceptable model under the budget')
    || readSeatModelDirective(root, noneSeat) !== null
    || appliedAfter !== null
    || sessionAfter !== null
    || !noneCase
  ) {
    return fail('none-claim-entry-failed', { appliedBefore, claimOut, appliedAfter, sessionAfter, noneCase });
  }

  // 6) tierOfPolicyModel + pickHandModel preserve policy-defined model tiers
  const allUses = { implementation: true, review: true, judge: true, chat: true } as const;
  const customPlan: HandPlan = {
    source: 'pack',
    fallback: ['subscription-headroom', 'credits-by-balance'],
    tiers: {
      hard: [{ provider: 'custom-sub', model: 'policy-titan-v1', accounts: 'custom-sub', uses: allUses }],
      medium: [{ provider: 'custom-sub', model: 'policy-mid-v1', accounts: 'custom-sub', uses: allUses }],
      easy: [{ provider: 'custom-sub', model: 'policy-lite-v1', accounts: 'custom-sub', uses: allUses }],
    },
  };
  const customHard = pickHandModel('hard', () => 0.1, { plan: customPlan, paysBySubscription: () => true, creditsAllowed: () => false });
  const customMedium = pickHandModel('medium', () => 0.1, { plan: customPlan, paysBySubscription: () => true, creditsAllowed: () => false });
  const tierHard = tierOfPolicyModel({ provider: 'custom-sub', model: 'policy-titan-v1' }, customPlan);
  const tierMedium = tierOfPolicyModel({ provider: 'custom-sub', model: 'policy-mid-v1' }, customPlan);
  const tierEasy = tierOfPolicyModel({ provider: 'custom-sub', model: 'policy-lite-v1' }, customPlan);
  const tierUnknown = tierOfPolicyModel({ provider: 'custom-sub', model: 'unlisted' }, customPlan);
  if (
    customHard.tier !== 'hard' || customHard.model !== 'policy-titan-v1'
    || customMedium.tier !== 'medium' || customMedium.model !== 'policy-mid-v1'
    || tierHard !== 'hard' || tierMedium !== 'medium' || tierEasy !== 'easy' || tierUnknown !== null
  ) {
    return fail('policy-tier-mismatch', { customHard, customMedium, tierHard, tierMedium, tierEasy, tierUnknown });
  }

  // 7) YAML policy comments state explicit `none` / `no-directive`, zero «마지막 모델»
  const llmAccountsYaml = readFileSync(join(REPO_ROOT, 'graphs/policies/llm-accounts.yaml'), 'utf8');
  const llmAccountsNoneComment = llmAccountsYaml.split('\n').find(line => /^\s*#.*`none`/.test(line));
  const llmHandsYaml = readFileSync(join(REPO_ROOT, 'graphs/policies/llm/hands.yaml'), 'utf8');
  const llmUsesYaml = readFileSync(join(REPO_ROOT, 'graphs/policies/llm/uses.yaml'), 'utf8');
  if (
    llmAccountsYaml.includes('마지막 모델')
    || llmHandsYaml.includes('마지막 모델')
    || llmUsesYaml.includes('마지막 모델')
    || !llmAccountsNoneComment
    || !llmHandsYaml.includes('none')
    || !llmUsesYaml.includes('no-directive')
  ) {
    return fail('yaml-comment-not-none', {
      hasOldPhrase: [llmAccountsYaml, llmHandsYaml, llmUsesYaml].some(t => t.includes('마지막 모델')),
    });
  }

  ctx.recorder.event('guardian:fuel-keys-r3-edges', {
    seed: ctx.seed,
    engine: ctx.engine,
    unknownCreds: credRows.map(r => r.status),
    unrefreshedSoon: soon.map(c => c.provider),
    removeFailureRecorded: true,
    removeError: capturedLogs[0]?.data?.removeError,
    firstNullNote: firstNullPick.note,
    noneClaimLine: claimOut.line,
    policyTiers: { tierHard, tierMedium, tierEasy },
    llmAccountsNoneComment,
  });
  return { ok: true };
}

export const fuelKeysR3EdgesScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRD-FUEL-KEYS-R3-EDGES',
    title: '#40656 Terra r3 edges: undecodable exp+last_refresh→unknown · unrefreshedSoon codex-home only · noModelFallback remove failure · first-candidate null note · NONE via real claim entry · tierOfPolicyModel · YAML none comment',
    run: runFuelKeysR3Edges,
  },
];
