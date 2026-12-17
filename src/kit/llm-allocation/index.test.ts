import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadClaudeHandsPolicy, type ClaudeHandsPolicy, type FuelSample } from '../claude-hands/index.js';
import { decideLlmAccounts } from '../resource-facts/llm-decide.js';
import { loadReviewMixPolicy, type ClaudeAccountState } from '../review-mix/index.js';
import type { LlmStateEvent } from '../../resource-ledger/llm-policy-events.js';
import { publishGuardianLlmAllocation } from '../../loop-agent/v3/guardian-alloc-kind.js';
import {
  computeLlmAllocation,
  decideHandFromAllocation,
  decideReviewFromAllocation,
  llmAllocationPaths,
  loadRepoLlmAccountPack,
  readLlmAllocationLedger,
  writeLlmAllocationLedger,
} from './index.js';

const dirs: string[] = [];
const richPaceRows = (nowMs: number) => [
  { id: 'openai-codex:default', usedPercent: 20, capPercent: 100, endMs: nowMs + 100 * 3_600_000 }, // 출처: #47055 review.yaml adaptive / scene value
  { id: 'agy:Gemini Models', usedPercent: 5, capPercent: 95, endMs: nowMs + 80 * 3_600_000 }, // 출처: #47055 review.yaml adaptive / scene value
  { id: 'grok:default', usedPercent: 20, capPercent: 80, endMs: nowMs + 40 * 3_600_000 }, // 출처: #47055 review.yaml adaptive / scene value
];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeClaudePolicy(): ClaudeHandsPolicy {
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

function makeSample(account: string, nowMs: number, sevenUsed: number, resetOffsetHours: number, opts: {
  fiveUsed?: number;
  overage?: boolean;
  status?: string;
} = {}): FuelSample {
  // 출처: graphs/policies/claude-hands.yaml
  const hourMs = 3_600_000;
  return {
    account,
    at: nowMs - 60_000,
    overage: opts.overage ?? false,
    status: opts.status ?? 'allowed',
    windows: {
      seven_day: { used: sevenUsed, resetsAt: nowMs + resetOffsetHours * hourMs, status: opts.status ?? 'allowed' },
      five_hour: { used: opts.fiveUsed ?? 0.2, resetsAt: nowMs + 3 * hourMs, status: opts.status ?? 'allowed' },
    },
  };
}

function makeClaudeStates(root: string, nowMs: number, aUsed: number, bUsed = 0.25): ClaudeAccountState[] {
  return [
    { account: 'acct-a', home: join(root, 'home-a'), loggedIn: true, resetHint: 'mon', sample: makeSample('acct-a', nowMs, aUsed, 12) },
    { account: 'acct-b', home: join(root, 'home-b'), loggedIn: true, resetHint: 'wed', sample: makeSample('acct-b', nowMs, bUsed, 60) },
    { account: 'acct-c', home: join(root, 'home-c'), loggedIn: true, resetHint: 'fri', sample: makeSample('acct-c', nowMs, 0.1, 108) },
  ];
}

function makeLlmState(now: Date, codexLevels: Record<string, 'L0' | 'L1' | 'L2' | 'L3'>): LlmStateEvent {
  const levels: LlmStateEvent['levels'] = {};
  for (const [id, level] of Object.entries(codexLevels)) {
    levels[id] = { level, since: now.toISOString(), remainingPercent: level === 'L3' ? 0 : level === 'L2' ? 8 : 80 };
  }
  return { event: 'llm-state', at: now.toISOString(), by: 'GUARDIAN', revision: 'sim-rev', phase: 'normal', phaseSince: now.toISOString(), levels };
}

test('Guardian shifts both hands (DSP) and reviews (REVIEW-LOOP) from account A to B when A nears limit; 0 autonomous choice, 0 GLM review', () => {
  const root = mkdtempSync(join(tmpdir(), 'llm-alloc-unit-'));
  dirs.push(root);
  const now = new Date('2026-12-01T00:00:00.000Z');
  const loaded = loadRepoLlmAccountPack();
  const codexOrder = loaded.pack?.providers['openai-codex']?.order ?? [];
  const [codexPrimary, codexSecondary] = codexOrder;
  expect(codexPrimary).toBeString();
  expect(codexSecondary).toBeString();
  const reviewMix = loadReviewMixPolicy();
  const claudeHands = makeClaudePolicy();

  const allCodexLevels = (lv: 'L0' | 'L3', overridePrimary?: 'L3'): Record<string, 'L0' | 'L3'> =>
    Object.fromEntries(codexOrder.map((acct, i) => [`openai-codex:${acct}`, i === 0 && overridePrimary ? overridePrimary : lv]));

  // Phase 1: account A (Monday reset-nearest) has room; primary codex account is L0
  const decision1 = decideLlmAccounts({
    loaded,
    state: makeLlmState(now, allCodexLevels('L0')),
    events: [],
    now,
  });
  const pub1 = publishGuardianLlmAllocation(root, {
    llmDecision: decision1,
    llmPack: loaded.pack,
    reviewMix,
    claudeHands,
    claudeAccounts: makeClaudeStates(root, now.getTime(), 0.4),
    grokUsable: true, weeklyUsableAt: () => true,
    now,
    defaultClaudeHome: join(root, 'home-default'),
  });
  expect(pub1.ok).toBe(true);
  if (!pub1.ok) throw new Error(pub1.error);
  expect(pub1.snapshot.activeClaudeHandAccount).toBe('acct-a');
  expect(pub1.snapshot.activeClaudeReviewAccount).toBe('acct-a');
  expect(pub1.snapshot.activeCodexAccount).toBe(codexPrimary!);

  // DSP & REVIEW-LOOP read-only projections
  const read1Dsp = readLlmAllocationLedger(root, { consumer: 'DSP', recordAudit: true, now });
  expect(read1Dsp.ok).toBe(true);
  if (!read1Dsp.ok) throw new Error(read1Dsp.error);
  const hard1 = decideHandFromAllocation(read1Dsp.snapshot, 'hard');
  expect(hard1.autonomousChoice).toBe(false);
  expect(hard1.activeClaudeAccount).toBe('acct-a');
  expect(hard1.activeCodexAccount).toBe(codexPrimary!);

  const read1Rev = readLlmAllocationLedger(root, { consumer: 'REVIEW-LOOP', recordAudit: true, now });
  expect(read1Rev.ok).toBe(true);
  if (!read1Rev.ok) throw new Error(read1Rev.error);
  const rev1Sample = [41000, 41001].map((pr) => decideReviewFromAllocation(read1Rev.snapshot, pr));
  const rev1Claude = rev1Sample.find((d) => d.reviewer === 'claude-acp');
  expect(rev1Claude?.claudeAccount).toBe('acct-a');
  expect(rev1Claude?.env.CLAUDE_CONFIG_DIR).toBe(join(root, 'home-a'));

  // Phase 2: account A hits limit (96% >= 95% stop_at) and primary codex account hits L3 -> Guardian shifts hands & reviews to B / secondary
  const t2 = new Date(now.getTime() + 600_000);
  const decision2 = decideLlmAccounts({
    loaded,
    state: makeLlmState(t2, allCodexLevels('L0', 'L3')),
    events: [],
    now: t2,
  });
  const pub2 = publishGuardianLlmAllocation(root, {
    llmDecision: decision2,
    // REVIEW-SUPPLY-ADAPTIVE: the usage pace rows the split reads (codex · agy neon · grok with room) — absent = fail-closed
    paceRows: richPaceRows(t2.getTime()),
    llmPack: loaded.pack,
    reviewMix,
    claudeHands,
    claudeAccounts: makeClaudeStates(root, t2.getTime(), 0.96, 0.25),
    grokUsable: true, weeklyUsableAt: () => true,
    now: t2,
    defaultClaudeHome: join(root, 'home-default'),
  });
  expect(pub2.ok).toBe(true);
  if (!pub2.ok) throw new Error(pub2.error);
  expect(pub2.snapshot.seq).toBe(2);
  expect(pub2.snapshot.activeClaudeHandAccount).toBe('acct-b');
  expect(pub2.snapshot.activeClaudeReviewAccount).toBe('acct-b');
  expect(pub2.snapshot.activeCodexAccount).toBe(codexSecondary!);
  expect(pub2.snapshot.switches).toContain('claude-hand: acct-a -> acct-b');
  expect(pub2.snapshot.switches).toContain('claude-review: acct-a -> acct-b');
  expect(pub2.snapshot.switches).toContain(`codex: ${codexPrimary} -> ${codexSecondary}`);

  // DSP & REVIEW-LOOP both pick up acct-b / secondary codex from Guardian's ledger without any autonomous calculation
  const read2Dsp = readLlmAllocationLedger(root, { consumer: 'DSP', recordAudit: true, now: t2 });
  expect(read2Dsp.ok).toBe(true);
  if (!read2Dsp.ok) throw new Error(read2Dsp.error);
  const hard2 = decideHandFromAllocation(read2Dsp.snapshot, 'hard');
  expect(hard2.activeClaudeAccount).toBe('acct-b');
  expect(hard2.activeCodexAccount).toBe(codexSecondary!);
  expect(hard2.autonomousChoice).toBe(false);

  const read2Rev = readLlmAllocationLedger(root, { consumer: 'REVIEW-LOOP', recordAudit: true, now: t2 });
  expect(read2Rev.ok).toBe(true);
  if (!read2Rev.ok) throw new Error(read2Rev.error);
  const pickedReviewers: string[] = [];
  for (const pr of [41001, 41002, 41003, 41004, 41005, 41006]) {
    const dec = decideReviewFromAllocation(read2Rev.snapshot, pr);
    if (dec.reviewer) pickedReviewers.push(dec.reviewer);
    expect(dec.claudeAccount).toBe('acct-b');
    if (dec.reviewer === 'claude-acp') expect(dec.env.CLAUDE_CONFIG_DIR).toBe(join(root, 'home-b'));
  }
  expect(pickedReviewers.some((r) => /glm|z-?ai|zhipu/iu.test(r))).toBe(false);
  expect(pickedReviewers.includes('claude-acp')).toBe(true);
  expect(pickedReviewers.some((r) => r === 'gemini-acp' || r === 'terra')).toBe(true);

  // Consumer read audit records autonomousChoice=false for every read
  const auditLines = readFileSync(llmAllocationPaths(root).auditPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  expect(auditLines.length).toBe(4);
  expect(auditLines.every((r: { autonomousChoice: boolean }) => r.autonomousChoice === false)).toBe(true);
});

test('Single write door refuses DSP/REVIEW-LOOP writes and fail-closed rejects GLM tampering or corrupt snapshots', () => {
  const root = mkdtempSync(join(tmpdir(), 'llm-alloc-faults-'));
  dirs.push(root);
  const now = new Date('2026-12-01T00:00:00.000Z');
  const loaded = loadRepoLlmAccountPack();
  const reviewMix = loadReviewMixPolicy();
  const claudeHands = makeClaudePolicy();
  const decision = decideLlmAccounts({ loaded, state: null, events: [], now });
  const snap = computeLlmAllocation({
    llmDecision: decision,
    llmPack: loaded.pack,
    reviewMix,
    claudeHands,
    claudeAccounts: makeClaudeStates(root, now.getTime(), 0.2),
    grokUsable: true, weeklyUsableAt: () => true,
    now,
    defaultClaudeHome: join(root, 'home-default'),
  });

  // Non-GUARDIAN writers are refused fail-closed
  expect(writeLlmAllocationLedger(root, snap, 'DSP').ok).toBe(false);
  expect(writeLlmAllocationLedger(root, snap, 'REVIEW-LOOP').ok).toBe(false);
  expect(readLlmAllocationLedger(root).ok).toBe(false);

  // GUARDIAN write succeeds
  expect(writeLlmAllocationLedger(root, snap, 'GUARDIAN').ok).toBe(true);

  // Tampering reviewRouting with GLM is refused on write AND on read
  const tampered = {
    ...snap,
    reviewRouting: {
      ...snap.reviewRouting,
      mix: { ...snap.reviewRouting.mix, glm: 50 } as unknown as typeof snap.reviewRouting.mix,
    },
  };
  expect(writeLlmAllocationLedger(root, tampered, 'GUARDIAN').ok).toBe(false);
  writeFileSync(llmAllocationPaths(root).snapshotPath, JSON.stringify(tampered), 'utf8');
  const readTampered = readLlmAllocationLedger(root);
  expect(readTampered.ok).toBe(false);
  if (!readTampered.ok) expect(readTampered.missing).toBe(false);

  // Corrupt JSON fails closed
  writeFileSync(llmAllocationPaths(root).snapshotPath, '{not-valid-json', 'utf8');
  const readCorrupt = readLlmAllocationLedger(root);
  expect(readCorrupt.ok).toBe(false);
  if (!readCorrupt.ok) expect(readCorrupt.missing).toBe(false);
});
