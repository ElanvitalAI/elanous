// SIM-WORLD supervisors · LOOP-AGENT-VOICE-API (0.4.2 P1 · OP):
// Verifies the single Nexus voice API door across all 3 surface adapters (els · webchat · telegram),
// world-ledger actor resolution (`loop:guardian`), journal-backed answer within 30s, cross-surface
// thread continuity, durable cross-surface proposal card approval, and fail-closed rejections
// across seeds 1–5 and both engines (legacy + graph).
import { join } from 'node:path';
import { appendJournal } from '../../../loop-agent/journal.js';
import { agentHome } from '../../../loop-agent/memory.js';
import {
  createElsVoiceAdapter,
  createTelegramVoiceAdapter,
  createWebchatVoiceAdapter,
} from '../../../nexus/api/agent-voice-adapters.js';
import {
  AgentVoiceProposalLedger,
  agentVoiceProposalLedgerPath,
  handleAgentVoice,
  type AgentVoiceRouteDeps,
} from '../../../nexus/api/agent-voice-api.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const VOICE_REPLY_SLA_MS = 30_000; // not-policy: sim-world SLA assertion · 출처: LOOP-AGENT-VOICE-API done_criterion (30초 안 일지 근거 답)

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runLoopAgentVoiceApiGuardian(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `voice-api-${ctx.engine}-s${ctx.seed}`);
  const ledgerFile = resourceLedgerPath(root);
  const nowIso = `2026-12-01T0${ctx.seed}:00:00.000Z`;
  const journalIso = `2026-12-01T0${ctx.seed - 1}:45:00.000Z`;
  const now = new Date(nowIso);
  const targetJob = `stale-job-s${ctx.seed}`;

  // 1. Register loop:guardian in the world ledger actor registry.
  recordWorldEvents([
    {
      event: 'world-actor',
      at: nowIso,
      by: 'OP',
      actor: {
        id: 'loop:guardian',
        kind: 'loop',
        mode: 'owner',
        registered: true,
        declaredState: 'live',
        purpose: 'fleet health and resource guard',
        owner: 'OP',
        heartbeatSource: 'seen',
        slaMin: 15,
      },
    },
    {
      event: 'world-sweep',
      at: nowIso,
      by: 'GUARDIAN',
      scope: 'registries',
      ok: true,
      appeared: ['loop:guardian'],
      gone: [],
      beats: { 'loop:guardian': nowIso },
      counts: { loop: 1 },
    },
  ], ledgerFile);

  // 2. Seed guardian's correction journal for today.
  appendJournal(agentHome(root, 'guardian'), [
    {
      v: 1,
      at: journalIso,
      agent: 'guardian',
      status: 'acted',
      action: 'reap',
      target: targetJob,
      what: `reaped stale worker ${targetJob} on sim-host-${ctx.seed}`,
      why: 'lease expired',
      before: 'running',
      after: 'reaped',
      evidence: [`lease:${targetJob}`],
      undo: null,
      source: 'tick',
      by: 'GUARDIAN',
    },
  ]);

  const recorded: Array<{ method: string; pathname: string; surface?: string }> = [];
  const deps: AgentVoiceRouteDeps = {
    authorize: (req) => req.headers.get('authorization') === 'Bearer sim-owner-token',
    stateRoot: root,
    worldLedgerPath: ledgerFile,
    now: () => now,
    invokeVoice: (vctx) => {
      const propose = vctx.request.text.includes('제안');
      return {
        text: `[${vctx.address} · ${ctx.engine}] ${vctx.journalText} (turns=${vctx.history.length})`,
        evidence: [`actor:${vctx.address}`, ...vctx.journalRefs],
        actions: propose ? ['propose:policy'] : ['read:journal'],
        proposals: propose
          ? [{
            kind: 'policy',
            title: `adjust-headroom-s${ctx.seed}`,
            summary: `Adjust worker headroom after reaping ${targetJob}`,
            payload: { seed: ctx.seed, target: targetJob },
            evidence: [...vctx.journalRefs],
          }]
          : [],
      };
    },
  };

  const fetchImpl = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    let surface: string | undefined;
    if (req.method === 'POST') {
      try {
        const j = (await req.clone().json()) as { surface?: string };
        surface = j.surface;
      } catch { /* ignore */ }
    }
    recorded.push({ method: req.method, pathname: url.pathname, ...(surface ? { surface } : {}) });
    return handleAgentVoice(req, deps);
  };

  const transport = { baseUrl: 'http://nexus.sim', authToken: 'sim-owner-token', fetchImpl };
  const els = createElsVoiceAdapter(transport);
  const webchat = createWebchatVoiceAdapter(transport);
  const telegram = createTelegramVoiceAdapter(transport);

  // 3. @guardian question via els -> must answer within 30s with journal evidence + durable proposal card.
  const t0 = performance.now();
  const r1 = await els.sayMention({
    message: '@guardian 오늘 교정 일지 근거와 정책 제안 알려줘',
    from: 'CROWN',
    refs: [`sim:seed-${ctx.seed}`],
  });
  const elapsedMs = performance.now() - t0;
  if (elapsedMs > VOICE_REPLY_SLA_MS) {
    return fail('guardian-voice-sla-exceeded', { elapsedMs, slaMs: VOICE_REPLY_SLA_MS });
  }
  const expectedJournalRef = `journal:guardian@${journalIso}:reap:${targetJob}`;
  if (r1.address !== 'loop:guardian' || !r1.text.includes(targetJob) || !r1.evidence.includes(expectedJournalRef)) {
    return fail('guardian-journal-evidence-missing', { r1, expectedJournalRef });
  }
  if (r1.proposals.length !== 1 || r1.proposals[0]!.status !== 'open' || r1.proposals[0]!.originSurface !== 'els') {
    return fail('proposal-card-not-created', r1.proposals);
  }
  const proposalId = r1.proposals[0]!.id;

  // 4. Webchat continues the shared thread seamlessly.
  const r2 = await webchat.say({
    agentId: 'guardian',
    text: '후속 점검 결과는?',
    from: 'CROWN',
    refs: [`web:s${ctx.seed}`],
  });
  if (r2.thread !== r1.thread || !r2.text.includes('turns=1')) {
    return fail('cross-surface-thread-broken-webchat', { r1Thread: r1.thread, r2 });
  }

  // 5. Telegram continues the thread AND approves the proposal card raised from els.
  const r3 = await telegram.sayMention({
    message: '@loop:guardian 확인 완료',
    from: 'CROWN',
    refs: [`tg:s${ctx.seed}`],
  });
  if (r3.thread !== r1.thread || !r3.text.includes('turns=2')) {
    return fail('cross-surface-thread-broken-telegram', { r1Thread: r1.thread, r3 });
  }
  const approved = await telegram.decideProposal({
    agentId: 'guardian',
    proposalId,
    decision: 'approved',
    by: 'CROWN',
    reason: 'approved on telegram',
  });
  if (approved.status !== 'approved' || approved.originSurface !== 'els' || approved.decidedSurface !== 'telegram') {
    return fail('cross-surface-proposal-approval-mismatch', approved);
  }

  // Reload durable proposal ledger from disk and verify persistence.
  const reloaded = new AgentVoiceProposalLedger(agentVoiceProposalLedgerPath(root)).get(proposalId);
  if (!reloaded || reloaded.status !== 'approved' || reloaded.decidedSurface !== 'telegram') {
    return fail('proposal-ledger-reload-mismatch', reloaded);
  }

  // 6. Verify all 3 adapters literally invoked POST /v1/agents/guardian/voice.
  const voiceSurfaces = recorded
    .filter(r => r.method === 'POST' && r.pathname === '/v1/agents/guardian/voice')
    .map(r => r.surface);
  if (JSON.stringify(voiceSurfaces) !== JSON.stringify(['els', 'webchat', 'telegram'])) {
    return fail('adapters-did-not-share-endpoint', { recorded, voiceSurfaces });
  }

  // 7. Fail-closed checks: unregistered loop actor -> 404, unauthorized -> 401.
  const ghostRes = await handleAgentVoice(new Request('http://nexus.sim/v1/agents/ghost/voice', {
    method: 'POST',
    headers: { authorization: 'Bearer sim-owner-token', 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'hi', from: 'CROWN', refs: [] }),
  }), deps);
  if (ghostRes.status !== 404) return fail('unregistered-actor-not-rejected', { status: ghostRes.status });

  const unauthRes = await handleAgentVoice(new Request('http://nexus.sim/v1/agents/guardian/voice', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'hi', from: 'CROWN', refs: [] }),
  }), deps);
  if (unauthRes.status !== 401) return fail('unauthorized-not-rejected', { status: unauthRes.status });

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LOOP-AGENT-VOICE-API-GUARDIAN',
    title: 'Single Nexus POST /v1/agents/<id>/voice API across els/webchat/telegram adapters, world-ledger resolution, <30s journal-backed @guardian reply, shared thread, and cross-surface proposal approval',
    run: runLoopAgentVoiceApiGuardian,
  },
];
