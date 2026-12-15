import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { overlayPolicies } from '../../../kit/op-phase/index.js';
import { liveAgentDefs, livePhasePolicy } from '../../../kit/op-phase/live.js';
import { phaseCard } from '../../../loop-agent/v3/supervisor.js';
import { createBody, type Cell, type Hand, type Hint } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { buildWorkerCensus } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import type { SimWorldScenario } from '../types.js';

export async function replayDeadChildren(parent: string, phase = 'ACCEL') {
  const root = mkdtempSync(join(parent, 'dsp-requeue-'));
  try {
    const base = loadCard('dsp');
    const sub = liveAgentDefs(livePhasePolicy()).subs.find(s => s.agentId === base.id);
    if (!sub || !base.policies) throw new Error('DSP phase policy unavailable');
    const policies = overlayPolicies(base.policies, sub, { phase, knobs: {} });
    const card = phaseCard({ ...base, policies }, policies, null);
    const policy = loadWorkerProfilePolicy();
    if (!policy) throw new Error('worker profile policy unavailable');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const ports: AgentPorts = { memory, post: () => 1, beat() {}, speak() {}, llm: null };
    const now = Date.parse('2026-12-12T03:00:00Z');
    const age = policies.claim_after_hint_min! * 60_000;
    const updatedAt = new Date(now - age).toISOString();
    const registry = Array.from({ length: 12 }, (_, i) => ({
      id: `deadbeef-0000-4000-8000-${String(i).padStart(12, '0')}`, kind: 'agent',
      actualState: 'stalled', updatedAt, capabilitiesJson: JSON.stringify({ driver: 'child-harness' }),
      owner: null, parent: null, host: null,
    }));
    const hands: Hand[] = [{ seat: 'HAND-A', state: 'idle' }, { seat: 'HAND-B', state: 'idle' }];
    const cells: Cell[] = ['A', 'B', 'C'].map(id => ({ id, title: id, status: 'yellow', paths: [] }));
    const hints: Record<string, Hint> = { A: { seat: 'HAND-A', until: new Date(now + age).toISOString() } };
    const state = memory.readState();
    state.acted['assign:A@HAND-A'] = updatedAt;
    memory.writeState(state);
    const claims: string[] = [];
    const cleanup: string[] = [];
    const body = createBody({ stateRoot: root, card }, {
      readHands: () => hands,
      readCells: () => ({ version: '0.4.16', cells }),
      readHints: () => ({ ...hints }),
      readCensus: at => buildWorkerCensus({
        hands: hands.map(h => ({ ...h, home: 'OP', stalled: h.seat === 'HAND-LIVE' })),
        registry, policy, now: at.getTime(), discovery: null, census: null,
      }),
      readStalledHands: () => registry.map(r => r.id.toUpperCase()),
      hint: (cell, seat) => { hints[cell] = { seat, until: new Date(now + age).toISOString() }; },
      unhint: cell => delete hints[cell],
      modelFor: () => ({ line: 'fixture', tier: 'easy' }),
      post: (_key, to, message) => { if (to === 'GUARDIAN') cleanup.push(message); return 1; },
      wake: () => 'wake typed',
      claimFor: seat => { claims.push(seat); return { ok: true, cell: 'A', line: 'claimed' }; },
    });
    const first = (await tickAgent(card, body, ports, new Date(now))).acted;
    const firstClaims = [...claims];
    if (claims.includes('HAND-A')) {
      cells[0] = { ...cells[0]!, owner: 'HAND-A' };
      hands[0] = { seat: 'HAND-A', state: 'working', cell: 'A' };
    }
    hands.push({ seat: 'HAND-LIVE', state: 'working' });
    const second = (await tickAgent(card, body, ports, new Date(now + 60_000))).acted;
    const once = registry.every(r => cleanup.filter(m => m.toLowerCase().includes(r.id)).length === 1);
    return { phase, cap: card.rights.maxPerTick, first, second, firstClaims, once };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DSP-REQUEUE-DEAD-HARNESS-CHILD',
  title: 'Stalled registry children leave DSP slots for live hands',
  async run(ctx) {
    const r = await replayDeadChildren(ctx.universeRoot, ctx.seed % 2 ? 'ACCEL' : 'NORMAL');
    ctx.recorder.event('dsp.requeue', r);
    if (!r.once || !r.firstClaims.includes('HAND-A') || !r.first.includes('assign:B@HAND-B') || r.first.some(a => a.startsWith('requeue-stalled-hand:'))
      || [...r.first, ...r.second].some(a => a.toLowerCase().includes('deadbeef'))
      || !r.second.includes('requeue-stalled-hand:C@HAND-LIVE')) {
      return { ok: false, reason: 'unexpected DSP recovery or claim', diff: JSON.stringify(r) };
    }
    return { ok: true };
  },
}];
