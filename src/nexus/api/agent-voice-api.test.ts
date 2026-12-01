import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendJournal } from '../../loop-agent/journal.js';
import { agentHome } from '../../loop-agent/memory.js';
import { recordWorldEvents, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import {
  createElsVoiceAdapter,
  createTelegramVoiceAdapter,
  createWebchatVoiceAdapter,
  parseLoopAgentMention,
} from './agent-voice-adapters.js';
import {
  AgentVoiceProposalLedger,
  agentVoiceProposalLedgerPath,
  handleAgentVoice,
  resolveLoopAgentActor,
  type AgentVoiceRouteDeps,
} from './agent-voice-api.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeIsolatedUniverse(nowIso = '2026-12-01T04:00:00.000Z') {
  const root = mkdtempSync(join(tmpdir(), 'agent-voice-api-'));
  dirs.push(root);
  const now = new Date(nowIso);
  const ledgerFile = resourceLedgerPath(root);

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
        purpose: 'host health and resource guard',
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

  appendJournal(agentHome(root, 'guardian'), [
    {
      v: 1,
      at: '2026-12-01T03:30:00.000Z',
      agent: 'guardian',
      status: 'acted',
      action: 'reap',
      target: 'zombie-pregate-901',
      what: 'reaped stale pregate worker on worker-a',
      why: 'exceeded TTL',
      before: 'running',
      after: 'reaped',
      evidence: ['lease:zombie-pregate-901'],
      undo: null,
      source: 'tick',
      by: 'GUARDIAN',
    },
  ]);

  const recordedRequests: Array<{ method: string; pathname: string; surface?: string }> = [];
  let proposalCount = 0;

  const deps: AgentVoiceRouteDeps = {
    authorize: (req) => req.headers.get('authorization') === 'Bearer test-owner-token',
    stateRoot: root,
    worldLedgerPath: ledgerFile,
    now: () => now,
    invokeVoice: (ctx) => {
      const wantsProposal = ctx.request.text.includes('제안') || ctx.request.text.includes('policy');
      const proposals = wantsProposal
        ? [{
          kind: 'policy' as const,
          title: `host-cap-adjust-${++proposalCount}`,
          summary: 'Raise worker headroom ceiling based on today journal reap pattern',
          payload: { key: 'host_load_per_cpu_max', to: 2 },
          evidence: [...ctx.journalRefs],
        }]
        : [];
      return {
        text: `[${ctx.address}] ${ctx.journalText} (priorTurns=${ctx.history.length})`,
        evidence: [`actor:${ctx.address}`, ...ctx.journalRefs],
        actions: wantsProposal ? ['propose:policy'] : ['read:journal'],
        proposals,
      };
    },
  };

  const fetchImpl = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    let surface: string | undefined;
    if (req.method === 'POST') {
      const cloned = req.clone();
      try {
        const j = (await cloned.json()) as { surface?: string };
        surface = j.surface;
      } catch { /* ignore */ }
    }
    recordedRequests.push({ method: req.method, pathname: url.pathname, ...(surface ? { surface } : {}) });
    return handleAgentVoice(req, deps);
  };

  const transport = { baseUrl: 'http://nexus.local', authToken: 'test-owner-token', fetchImpl };
  return { root, ledgerFile, deps, transport, recordedRequests, now };
}

describe('LOOP-AGENT-VOICE-API', () => {
  test('resolves loop:<id> strictly from world ledger actor registry and rejects unregistered actors', async () => {
    const u = makeIsolatedUniverse();
    const ok = resolveLoopAgentActor('guardian', { stateRoot: u.root, worldLedgerPath: u.ledgerFile, now: () => u.now });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.address).toBe('loop:guardian');
      expect(ok.actor.kind).toBe('loop');
      expect(ok.actor.registered).toBe(true);
    }

    const missing = await handleAgentVoice(new Request('http://nexus.local/v1/agents/unregistered-bot/voice', {
      method: 'POST',
      headers: { authorization: 'Bearer test-owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'status?', from: 'CROWN', refs: [] }),
    }), u.deps);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'agent-not-registered', address: 'loop:unregistered-bot' });

    const unauth = await handleAgentVoice(new Request('http://nexus.local/v1/agents/guardian/voice', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'status?', from: 'CROWN', refs: [] }),
    }), u.deps);
    expect(unauth.status).toBe(401);
  });

  test('els, webchat, and telegram thin adapters all call POST /v1/agents/<id>/voice, share thread continuity, and approve durable proposals across surfaces', async () => {
    const u = makeIsolatedUniverse();
    const els = createElsVoiceAdapter(u.transport);
    const webchat = createWebchatVoiceAdapter(u.transport);
    const telegram = createTelegramVoiceAdapter(u.transport);

    expect(parseLoopAgentMention('@guardian 오늘 교정 일지 알려주고 policy 제안 올려')).toEqual({
      agentId: 'guardian',
      text: '오늘 교정 일지 알려주고 policy 제안 올려',
    });

    // 1. els room asks @guardian -> receives journal evidence + durable policy proposal card.
    const r1 = await els.sayMention({
      message: '@guardian 오늘 교정 일지 알려주고 policy 제안 올려',
      from: 'CROWN',
      refs: ['room:els-main'],
    });
    expect(r1.address).toBe('loop:guardian');
    expect(r1.surface).toBe('els');
    expect(r1.text).toContain('reap:zombie-pregate-901');
    expect(r1.text).toContain('priorTurns=0');
    expect(r1.evidence).toContain('journal:guardian@2026-12-01T03:30:00.000Z:reap:zombie-pregate-901');
    expect(r1.actions).toEqual(['propose:policy']);
    expect(r1.proposals).toHaveLength(1);
    const proposalId = r1.proposals[0]!.id;
    expect(r1.proposals[0]).toMatchObject({
      kind: 'policy',
      status: 'open',
      originSurface: 'els',
      raisedBy: 'loop:guardian',
    });

    // 2. webchat continues the SAME conversation thread without specifying a new thread id.
    const r2 = await webchat.say({
      agentId: 'guardian',
      text: '그 다음 상태는?',
      from: 'CROWN',
      refs: ['web:session-1'],
    });
    expect(r2.surface).toBe('webchat');
    expect(r2.thread).toBe(r1.thread);
    expect(r2.text).toContain('priorTurns=1');

    // 3. telegram continues the thread AND approves the proposal card that originated on els.
    const r3 = await telegram.sayMention({
      message: '@loop:guardian 승인할게',
      from: 'CROWN',
      refs: ['tg:chat-9'],
    });
    expect(r3.surface).toBe('telegram');
    expect(r3.thread).toBe(r1.thread);
    expect(r3.text).toContain('priorTurns=2');

    const approved = await telegram.decideProposal({
      agentId: 'guardian',
      proposalId,
      decision: 'approved',
      by: 'CROWN',
      reason: 'approved from telegram',
    });
    expect(approved).toMatchObject({
      id: proposalId,
      status: 'approved',
      originSurface: 'els',
      decidedSurface: 'telegram',
      decidedBy: 'CROWN',
      decisionReason: 'approved from telegram',
    });

    // 4. Reload durable ledger from disk and verify cross-surface approval persisted + double-decide returns 409.
    const reloaded = new AgentVoiceProposalLedger(agentVoiceProposalLedgerPath(u.root));
    expect(reloaded.get(proposalId)).toMatchObject({
      id: proposalId,
      status: 'approved',
      originSurface: 'els',
      decidedSurface: 'telegram',
    });
    const dupRes = await handleAgentVoice(new Request(`http://nexus.local/v1/agents/guardian/proposals/${proposalId}/decide`, {
      method: 'POST',
      headers: { authorization: 'Bearer test-owner-token', 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'rejected', by: 'CROWN', surface: 'webchat' }),
    }), u.deps);
    expect(dupRes.status).toBe(409);

    // 5. Literal verification that all 3 adapters called the exact same POST /v1/agents/guardian/voice endpoint.
    const voiceCalls = u.recordedRequests.filter(r => r.method === 'POST' && r.pathname === '/v1/agents/guardian/voice');
    expect(voiceCalls).toEqual([
      { method: 'POST', pathname: '/v1/agents/guardian/voice', surface: 'els' },
      { method: 'POST', pathname: '/v1/agents/guardian/voice', surface: 'webchat' },
      { method: 'POST', pathname: '/v1/agents/guardian/voice', surface: 'telegram' },
    ]);

    // 6. Shared thread readable from any adapter carries all 3 turns in order.
    const sharedTurns = await webchat.readThread('guardian');
    expect(sharedTurns.map(t => t.from)).toEqual(['CROWN@els', 'CROWN@webchat', 'CROWN@telegram']);
  });
});
