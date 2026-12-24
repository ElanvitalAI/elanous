import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { loadReviewPlacementPolicy, placeSelfReview, type PlacementRunDeps } from '../../../agent-substrate/review-placement.js';
import type { SimWorldScenario } from '../types.js';
import { pinFixedReviewColumn } from '../../../kit/review-mix/fixed-column.fixture.js';
import { writeLlmAllocationLedger, type LlmAllocationSnapshot } from '../../../kit/llm-allocation/index.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { loadCard } from '../../../loop-agent/card.js';
import { join } from 'node:path';
import { authorRatioLine, authorSource, reviewAuthors } from '../../../kit/review-mix/author.js';
import { cellWriterLeasePath, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48869', title: 'Review placement refreshes author evidence',
  async run(ctx) {
    const policy = { ...loadReviewMixPolicy(), mix: { terra: 50, 'claude-acp': 50, 'gemini-acp': 0 }, stickyReassign: undefined };
    const family = policy.independence!.reviewerFamily.terra;
    const pr = Array.from({ length: 100 }, (_, n) => 48000 + n).find(n => decideReviewer({ pr: n, policy, signals: null }).reviewer === 'terra')!;
    const decision = decideReviewer({ pr, policy, signals: null, authorFamilies: [] });
    const issues: string[] = [];
    const evidenceRoot = join(ctx.universeRoot, 'authors');
    const head = 'a'.repeat(40);
    const source = authorSource(JSON.stringify({ headRefName: 'feature/claude', headRefOid: head, commits: [{ messageHeadline: 'Claude implementation' }] }));
    const unknownSource = authorSource(JSON.stringify({ headRefName: 'feature/ordinary', headRefOid: 'b'.repeat(40), commits: [] }));
    fileLeaseStore(cellWriterLeasePath(evidenceRoot)).append({ cell: 'EXAMPLE', version: '0.4.27', seat: 'HAND', worktree: evidenceRoot, head,
      startedAt: '2026-12-24T00:00:00Z', endedAt: null, lastReceipt: null, lastReceiptAt: null,
      assignment: { worker: 'fixture', brain: 'codex', host: 'fixture', door: 'mission' } });
    const authors = reviewAuthors(evidenceRoot, pr, source, policy);
    const unknown = reviewAuthors(evidenceRoot, pr + 1, unknownSource, policy);
    const ratio = authorRatioLine([authors, unknown]);
    if (authors.join(',') !== family || unknown.length !== 0 || ratio !== 'Author unknown ratio: 1/2 (50.0%)') issues.push(`U1 lease and unknown expected ${family}, empty and 1/2 (50.0%), observed ${authors}, ${unknown}, ${ratio}`);
    const restore = pinFixedReviewColumn();
    try {
      const root = join(ctx.universeRoot, 'allocation');
      const tier = <T extends 'hard' | 'medium' | 'easy'>(value: T) => ({ tier: value, models: [], activeCodexAccount: null, activeClaudeAccount: null, claudeFirst: false, reason: 'scene' });
      const snapshot: LlmAllocationSnapshot = { schema: 'llm-allocation/v1', writtenBy: 'GUARDIAN', writtenAt: new Date().toISOString(), seq: 1, revision: 'scene',
        phase: 'scene', claudeRotation: [], activeClaudeHandAccount: null, activeClaudeReviewAccount: null,
        codexAccounts: [], activeCodexAccount: null, openRouterUsable: false, grokWeeklyCapPercent: null, grokUsable: false,
        handModels: { hard: tier('hard'), medium: tier('medium'), easy: tier('easy') }, fallbackChain: [], switches: [],
        reviewRouting: { mix: { terra: 50, 'gemini-acp': 50 }, sticky: 'pr', blocked: {}, whenBlocked: ['grok'], forbid: ['glm'], activeClaudeAccount: null, activeClaudeHome: null, defaultClaudeHome: '', grokUsable: false, geminiBlocked: null } };
      const written = writeLlmAllocationLedger(root, snapshot, 'GUARDIAN');
      if (!written.ok) throw new Error(written.error);
      const loop = liveReviewLoopDeps({ stateRoot: root, card: loadCard('review-loop') });
      const terraPr = Array.from({ length: 100 }, (_, n) => 48000 + n).find(n => loop.decide(n, []).reviewer === 'terra')!;
      const authored = loop.decide(terraPr, authors);
      const ordinary = loop.decide(terraPr, []);
      if (authored.reviewer === 'terra' || authored.order.includes('terra') || authored.fallback.includes('terra')) issues.push(`C1 allocation expected no terra for codex author, observed ${authored.reviewer} order ${authored.order}`);
      if (ordinary.reviewer !== 'terra') issues.push(`E1 allocation expected terra for unknown author, observed ${ordinary.reviewer}`);
      const card = loadCard('review-loop');
      const now = new Date('2026-12-24T03:00:00Z');
      const started: string[] = [];
      const body = createReviewLoopBody({ stateRoot: root, card }, { ...loop,
        landRows: () => [{ at: new Date(now.getTime() - 600000).toISOString(), pr: terraPr, head, event: 'decision', cls: 'review-required' }],
        authorFamilies: () => authors, freeSlots: () => 1, hostRoom: () => 1, fleetRoom: undefined,
        result: () => null, alive: () => false, logTail: () => '', start: (_pr, _head, reviewer) => { started.push(reviewer); return { ok: true, token: 'scene', pid: 12345 }; },
        release: () => {}, heartbeat: () => {}, stop: () => true, post: () => null,
        judgeRequests: () => [], trainRequests: () => [], identityKey: () => null, sameIdentity: (_pr, a, b) => a === b,
      });
      await withPolicies(card.policies, async () => {
        const tick = { now, card } as BodyCtx;
        const obs = await body.observe(tick) as Observation;
        for (const action of body.plan(obs, tick)) await body.actions[action.action]!.run(action.target ?? '', { ...tick, obs, by: 'test' });
      });
      if (started.length !== 1 || started[0] === 'terra') issues.push(`U1 tick expected exactly one independent review start, observed ${started.join(',') || 'none'}`);
    } finally { restore(); }
    for (const mode of ['lease', 'unreadable', 'unknown'] as const) {
      let executed = 'none'; let reads = 0;
      const deps: PlacementRunDeps = {
        hosts: () => ({ localCap: null, hosts: [] }), ssh: () => ({ rc: 0 }), localFiles: () => null, takeFiles: () => {},
        overCapAllow: () => null, seedOutbox: () => null, mergeOutbox: async () => ({ appended: {}, jud: [] }),
        callId: () => 'fixture', sleep: () => {}, now: () => 0, log: () => {},
        sticky: { policy: () => policy, read: () => undefined, authors: () => { reads++; return mode === 'unreadable' ? null : mode === 'lease' ? reviewAuthors(evidenceRoot, pr, source, policy) : reviewAuthors(evidenceRoot, pr + 1, unknownSource, policy); }, attemptState: async () => undefined, record: () => true },
        brainChoices: () => (host, reviewer) => ({ ok: true, host, role: 'review', account: 'fixture', id: policy.reviewers[reviewer].engine, provider: 'openai-codex', model: '', billing: 'subscription', why: 'fixture', skipped: [], failoverLeft: 0 }),
      };
      const rc = await placeSelfReview({ localHost: 'local', reviewArgv: [String(pr)], prArgs: [String(pr)], env: { NODE_ENV: 'test' }, policy: loadReviewPlacementPolicy(), brain: { reviewer: 'terra', decision }, runLocal: async brain => { executed = brain.reviewer; return 0; } }, deps);
      if (mode === 'lease' && (executed === 'terra' || executed === 'none' || reads !== 1)) issues.push(`C1 lease expected independent reviewer and one fresh read, observed ${executed} and ${reads} reads`);
      if (mode === 'unreadable' && (rc !== 75 || executed !== 'none' || reads !== 1)) issues.push(`E1 unreadable expected rc 75 and no execution with one fresh read, observed rc ${rc} reviewer ${executed} reads ${reads}`);
      if (mode === 'unknown' && (executed !== 'terra' || reads !== 1)) issues.push(`U1 unknown expected terra and one fresh read, observed ${executed} and ${reads} reads`);
    }
    ctx.recorder.event('placement', { pr, issues });
    return issues.length ? { ok: false, reason: issues.join('\u2028'), diff: issues.join('\u2028') } : { ok: true };
  },
}];
