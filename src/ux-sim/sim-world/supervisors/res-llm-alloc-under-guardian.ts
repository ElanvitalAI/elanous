// SIM-WORLD supervisors · RES-LLM-ALLOC-UNDER-GUARDIAN (0.4.2 P0 · 내부 문서 `FEDERATION-SHARED-STATE` §3a).
// Verifies across seeds 1-5 x legacy/graph:
//   1. RES-LLM-ALLOC-SHIFT: Account A nears limit -> Guardian allocation ledger shifts hands (DSP) & reviews (REVIEW-LOOP)
//      to Account B; DSP & review loop autonomous selection = 0; GLM review = 0 (including full-exhaustion fallback).
//   2. RES-LLM-ALLOC-FAULTS: Non-Guardian writes refused, GLM tampering refused on write/read, corrupt snapshot fail-closed,
//      and cold reload after restart preserves exact seq/revision/routing.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadClaudeHandsPolicy, type ClaudeHandsPolicy, type FuelSample } from '../../../kit/claude-hands/index.js';
import {
  decideHandFromAllocation,
  decideReviewFromAllocation,
  llmAllocationPaths,
  loadRepoLlmAccountPack,
  readLlmAllocationLedger,
  writeLlmAllocationLedger,
} from '../../../kit/llm-allocation/index.js';
import { decideLlmAccounts } from '../../../kit/resource-facts/llm-decide.js';
import { loadReviewMixPolicy, type ClaudeAccountState } from '../../../kit/review-mix/index.js';
import { publishGuardianLlmAllocation } from '../../../loop-agent/v3/guardian-alloc-kind.js';
import type { LlmStateEvent } from '../../../resource-ledger/llm-policy-events.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function simClaudePolicy(): ClaudeHandsPolicy {
  const base = loadClaudeHandsPolicy();
  return {
    ...base,
    accounts: {
      default: { hands: false, review: true, resetHint: 'fri' },
      'acct-a': { hands: true, review: true, resetHint: 'mon' },
      'acct-b': { hands: true, review: true, resetHint: 'wed' },
      'acct-c': { hands: true, review: true, resetHint: 'fri' },
    },
  };
}

function sampleFor(account: string, nowMs: number, sevenUsed: number, resetHours: number, fiveUsed = 0.2): FuelSample {
  // 출처: graphs/policies/claude-hands.yaml
  const hourMs = 3_600_000;
  return {
    account,
    at: nowMs - 60_000,
    overage: false,
    status: 'allowed',
    windows: {
      seven_day: { used: sevenUsed, resetsAt: nowMs + resetHours * hourMs, status: 'allowed' },
      five_hour: { used: fiveUsed, resetsAt: nowMs + 3 * hourMs, status: 'allowed' },
    },
  };
}

function codexState(now: Date, levelsMap: Record<string, 'L0' | 'L1' | 'L2' | 'L3'>): LlmStateEvent {
  const levels: LlmStateEvent['levels'] = {};
  for (const [id, level] of Object.entries(levelsMap)) {
    levels[id] = { level, since: now.toISOString(), remainingPercent: level === 'L3' ? 0 : level === 'L2' ? 8 : 75 };
  }
  return { event: 'llm-state', at: now.toISOString(), by: 'GUARDIAN', revision: 'sim-rev', phase: 'normal', phaseSince: now.toISOString(), levels };
}

async function runShiftScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `llm-alloc-shift-s${ctx.seed}-${ctx.engine}`);
  mkdirSync(stateRoot, { recursive: true });
  const loaded = loadRepoLlmAccountPack();
  if (!loaded.pack) return fail('pack-missing', loaded.errors.join('; '));
  const codexOrder = loaded.pack.providers['openai-codex']?.order ?? [];
  const [codexPrimary, codexSecondary] = codexOrder;
  if (!codexPrimary || !codexSecondary) return fail('codex-order-short', codexOrder.join(','));
  const reviewMix = loadReviewMixPolicy();
  const claudeHands = simClaudePolicy();
  const defaultHome = join(stateRoot, 'home-default');

  const codexLevelsFor = (lv: 'L0' | 'L3', overridePrimary?: 'L3'): Record<string, 'L0' | 'L3'> =>
    Object.fromEntries(codexOrder.map((acct, i) => [`openai-codex:${acct}`, i === 0 && overridePrimary ? overridePrimary : lv]));

  // Seed-perturbed timestamp keeps replay deterministic per seed
  const t1 = new Date(Date.parse('2026-12-01T00:00:00.000Z') + ctx.seed * 60_000);
  const aInitialUsed = 0.3 + (ctx.seed % 3) * 0.05;
  const states1: ClaudeAccountState[] = [
    { account: 'acct-a', home: join(stateRoot, 'home-a'), loggedIn: true, resetHint: 'mon', sample: sampleFor('acct-a', t1.getTime(), aInitialUsed, 12) },
    { account: 'acct-b', home: join(stateRoot, 'home-b'), loggedIn: true, resetHint: 'wed', sample: sampleFor('acct-b', t1.getTime(), 0.2, 60) },
    { account: 'acct-c', home: join(stateRoot, 'home-c'), loggedIn: true, resetHint: 'fri', sample: sampleFor('acct-c', t1.getTime(), 0.1, 108) },
  ];
  const d1 = decideLlmAccounts({
    loaded,
    state: codexState(t1, codexLevelsFor('L0')),
    events: [],
    now: t1,
  });
  const p1 = publishGuardianLlmAllocation(stateRoot, {
    llmDecision: d1,
    llmPack: loaded.pack,
    reviewMix,
    claudeHands,
    claudeAccounts: states1,
    grokUsable: true, weeklyUsableAt: () => true,
    now: t1,
    defaultClaudeHome: defaultHome,
  });
  if (!p1.ok) return fail('publish-t1-failed', p1.error);
  if (p1.snapshot.activeClaudeHandAccount !== 'acct-a' || p1.snapshot.activeClaudeReviewAccount !== 'acct-a' || p1.snapshot.activeCodexAccount !== codexPrimary) {
    return fail('t1-wrong-initial-account', JSON.stringify(p1.snapshot.switches));
  }

  // Tick 2: Account A nears limit (96% >= 95% stop_at) & primary codex hits L3 -> Guardian shifts hands & reviews to B / secondary codex
  const t2 = new Date(t1.getTime() + 15 * 60_000);
  const states2: ClaudeAccountState[] = [
    { account: 'acct-a', home: join(stateRoot, 'home-a'), loggedIn: true, resetHint: 'mon', sample: sampleFor('acct-a', t2.getTime(), 0.96, 12) },
    { account: 'acct-b', home: join(stateRoot, 'home-b'), loggedIn: true, resetHint: 'wed', sample: sampleFor('acct-b', t2.getTime(), 0.25, 60) },
    { account: 'acct-c', home: join(stateRoot, 'home-c'), loggedIn: true, resetHint: 'fri', sample: sampleFor('acct-c', t2.getTime(), 0.1, 108) },
  ];
  const d2 = decideLlmAccounts({
    loaded,
    state: codexState(t2, codexLevelsFor('L0', 'L3')),
    events: [],
    now: t2,
  });
  const p2 = publishGuardianLlmAllocation(stateRoot, {
    llmDecision: d2,
    llmPack: loaded.pack,
    reviewMix,
    claudeHands,
    claudeAccounts: states2,
    grokUsable: true, weeklyUsableAt: () => true,
    now: t2,
    defaultClaudeHome: defaultHome,
  });
  if (!p2.ok) return fail('publish-t2-failed', p2.error);
  if (p2.snapshot.activeClaudeHandAccount !== 'acct-b' || p2.snapshot.activeClaudeReviewAccount !== 'acct-b' || p2.snapshot.activeCodexAccount !== codexSecondary) {
    return fail('t2-shift-failed', `hand=${p2.snapshot.activeClaudeHandAccount} review=${p2.snapshot.activeClaudeReviewAccount} codex=${p2.snapshot.activeCodexAccount}`);
  }

  // DSP reads Guardian ledger (0 autonomous selection)
  let autonomousChoices = 0;
  let glmReviews = 0;
  const dspRead = readLlmAllocationLedger(stateRoot, { consumer: 'DSP', recordAudit: true, now: t2 });
  if (!dspRead.ok) return fail('dsp-read-failed', dspRead.error);
  for (const tier of ['hard', 'medium', 'easy'] as const) {
    const pick = decideHandFromAllocation(dspRead.snapshot, tier);
    if (pick.autonomousChoice !== false) autonomousChoices += 1;
    if (pick.activeClaudeAccount !== 'acct-b' || pick.activeCodexAccount !== codexSecondary) {
      return fail('dsp-wrong-account', `${tier}: claude=${pick.activeClaudeAccount} codex=${pick.activeCodexAccount}`);
    }
  }

  // REVIEW-LOOP reads Guardian ledger across PR batch (0 autonomous selection, 0 GLM)
  const revRead = readLlmAllocationLedger(stateRoot, { consumer: 'REVIEW-LOOP', recordAudit: true, now: t2 });
  if (!revRead.ok) return fail('review-read-failed', revRead.error);
  for (let i = 0; i < 6; i += 1) {
    const pr = 41100 + ctx.seed * 10 + i;
    const dec = decideReviewFromAllocation(revRead.snapshot, pr);
    if (dec.reviewer && /glm|z-?ai|zhipu/iu.test(dec.reviewer)) glmReviews += 1;
    if (dec.claudeAccount !== 'acct-b') return fail('review-wrong-claude-account', `pr=${pr} got=${dec.claudeAccount}`);
    if (dec.reviewer === 'claude-acp' && dec.env.CLAUDE_CONFIG_DIR !== join(stateRoot, 'home-b')) {
      return fail('review-wrong-home', `pr=${pr} env=${JSON.stringify(dec.env)}`);
    }
  }

  // Tick 3: All Codex + all Claude exhausted, Grok under cap -> reviews route to grok (0 GLM)
  const t3 = new Date(t2.getTime() + 15 * 60_000);
  const exhaustedClaude: ClaudeAccountState[] = [
    { account: 'acct-a', home: join(stateRoot, 'home-a'), loggedIn: true, resetHint: 'mon', sample: sampleFor('acct-a', t3.getTime(), 0.97, 11) },
    { account: 'acct-b', home: join(stateRoot, 'home-b'), loggedIn: true, resetHint: 'wed', sample: sampleFor('acct-b', t3.getTime(), 0.96, 59) },
    { account: 'acct-c', home: join(stateRoot, 'home-c'), loggedIn: true, resetHint: 'fri', sample: sampleFor('acct-c', t3.getTime(), 0.95, 107) },
  ];
  const d3 = decideLlmAccounts({
    loaded,
    state: codexState(t3, codexLevelsFor('L3')),
    events: [],
    now: t3,
  });
  const p3 = publishGuardianLlmAllocation(stateRoot, {
    llmDecision: d3,
    llmPack: loaded.pack,
    reviewMix,
    claudeHands,
    claudeAccounts: exhaustedClaude,
    grokUsable: true, weeklyUsableAt: () => true,
    geminiBlocked: 'agy quota reached',
    now: t3,
    defaultClaudeHome: defaultHome,
  });
  if (!p3.ok) return fail('publish-t3-failed', p3.error);
  const dec3 = decideReviewFromAllocation(p3.snapshot, 41200 + ctx.seed);
  if (dec3.reviewer !== 'grok') return fail('t3-expected-grok', `got=${dec3.reviewer}`);
  if (/glm|z-?ai|zhipu/iu.test(dec3.reviewer)) glmReviews += 1;

  // Tick 4: Grok over cap too -> waiver path (null reviewer, 0 GLM)
  const t4 = new Date(t3.getTime() + 15 * 60_000);
  const p4 = publishGuardianLlmAllocation(stateRoot, {
    llmDecision: d3,
    llmPack: loaded.pack,
    reviewMix,
    claudeHands,
    claudeAccounts: exhaustedClaude,
    grokUsable: false, weeklyUsableAt: () => false,
    geminiBlocked: 'agy quota reached',
    now: t4,
    defaultClaudeHome: defaultHome,
  });
  if (!p4.ok) return fail('publish-t4-failed', p4.error);
  const dec4 = decideReviewFromAllocation(p4.snapshot, 41200 + ctx.seed);
  if (dec4.reviewer !== null) return fail('t4-expected-null-waiver', `got=${dec4.reviewer}`);

  // Verify audit log recorded 0 autonomous choices
  const auditRows = readFileSync(llmAllocationPaths(stateRoot).auditPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { autonomousChoice: boolean });
  if (auditRows.some((r) => r.autonomousChoice !== false)) autonomousChoices += 1;
  if (autonomousChoices !== 0 || glmReviews !== 0) {
    return fail('invariant-breach', `autonomousChoices=${autonomousChoices} glmReviews=${glmReviews}`);
  }

  ctx.recorder.event('res-llm-alloc.shift', {
    seed: ctx.seed,
    engine: ctx.engine,
    t1Claude: p1.snapshot.activeClaudeHandAccount,
    t2Claude: p2.snapshot.activeClaudeHandAccount,
    t2Codex: p2.snapshot.activeCodexAccount,
    t3Review: dec3.reviewer,
    t4Review: dec4.reviewer,
    autonomousChoices,
    glmReviews,
  });
  return { ok: true };
}

async function runFaultsScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `llm-alloc-faults-s${ctx.seed}-${ctx.engine}`);
  mkdirSync(stateRoot, { recursive: true });
  const loaded = loadRepoLlmAccountPack();
  if (!loaded.pack) return fail('pack-missing', loaded.errors.join('; '));
  const reviewMix = loadReviewMixPolicy();
  const claudeHands = simClaudePolicy();
  const now = new Date(Date.parse('2026-12-01T01:00:00.000Z') + ctx.seed * 60_000);
  const states: ClaudeAccountState[] = [
    { account: 'acct-a', home: join(stateRoot, 'home-a'), loggedIn: true, resetHint: 'mon', sample: sampleFor('acct-a', now.getTime(), 0.96, 12) },
    { account: 'acct-b', home: join(stateRoot, 'home-b'), loggedIn: true, resetHint: 'wed', sample: sampleFor('acct-b', now.getTime(), 0.2, 60) },
  ];
  const d = decideLlmAccounts({ loaded, state: null, events: [], now });
  const pub = publishGuardianLlmAllocation(stateRoot, {
    llmDecision: d,
    llmPack: loaded.pack,
    reviewMix,
    claudeHands,
    claudeAccounts: states,
    grokUsable: true, weeklyUsableAt: () => true,
    now,
    defaultClaudeHome: join(stateRoot, 'home-default'),
  });
  if (!pub.ok) return fail('initial-publish-failed', pub.error);

  // Fault 1: Non-GUARDIAN write attempts fail closed
  const dspWrite = writeLlmAllocationLedger(stateRoot, pub.snapshot, 'DSP');
  const revWrite = writeLlmAllocationLedger(stateRoot, pub.snapshot, 'REVIEW-LOOP');
  if (dspWrite.ok || revWrite.ok) return fail('non-guardian-write-allowed', `dsp=${dspWrite.ok} rev=${revWrite.ok}`);

  // Fault 2: Cold reload after restart preserves exact seq, revision, and acct-b
  const reloaded = readLlmAllocationLedger(stateRoot);
  if (!reloaded.ok || reloaded.snapshot.seq !== pub.snapshot.seq || reloaded.snapshot.revision !== pub.snapshot.revision || reloaded.snapshot.activeClaudeHandAccount !== 'acct-b') {
    return fail('reload-mismatch', JSON.stringify(reloaded));
  }

  // Fault 3: GLM-tainted snapshot refused on both write and read
  const glmTainted = {
    ...pub.snapshot,
    reviewRouting: {
      ...pub.snapshot.reviewRouting,
      mix: { ...pub.snapshot.reviewRouting.mix, glm: 50 } as unknown as typeof pub.snapshot.reviewRouting.mix,
    },
  };
  if (writeLlmAllocationLedger(stateRoot, glmTainted, 'GUARDIAN').ok) return fail('glm-write-not-refused', 'expected refusal');
  writeFileSync(llmAllocationPaths(stateRoot).snapshotPath, JSON.stringify(glmTainted), 'utf8');
  const readGlm = readLlmAllocationLedger(stateRoot);
  if (readGlm.ok || readGlm.missing) return fail('glm-read-not-refused', JSON.stringify(readGlm));

  // Fault 4: Corrupt JSON fails closed
  writeFileSync(llmAllocationPaths(stateRoot).snapshotPath, '{corrupt', 'utf8');
  const readCorrupt = readLlmAllocationLedger(stateRoot);
  if (readCorrupt.ok || readCorrupt.missing) return fail('corrupt-read-not-refused', JSON.stringify(readCorrupt));

  ctx.recorder.event('res-llm-alloc.faults', {
    seed: ctx.seed,
    engine: ctx.engine,
    nonGuardianRefused: true,
    glmRefused: true,
    corruptRefused: true,
    reloadVerified: true,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'RES-LLM-ALLOC-SHIFT', title: 'Guardian LLM allocation shifts hands and reviews from account A to B with 0 autonomous choice and 0 GLM review', run: runShiftScenario },
  { id: 'RES-LLM-ALLOC-FAULTS', title: 'Guardian LLM allocation single door fails closed on non-Guardian writes, GLM tampering, and corrupt snapshots', run: runFaultsScenario },
];
