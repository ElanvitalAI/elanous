// LOOP-VOICE-SUPER-TURNS (0.4.3 P2 · #41273 follow-up) E4 sim:
// Verifies that `uses.yaml loop-voice.super_turns_factor: 2` multiplies both `voice.per_hour_max`
// (in loop-agent runtime & guardianVoiceCards) and `budget.llm_turns_per_hour` (in v3 smartConfig)
// for top-grade (`super`) agents such as GUARDIAN, while non-super agents keep ×1 and 0 stays 0.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { guardianDef } from '../guardian-agent/def.js';
import { guardianVoiceCards } from '../guardian-agent/smart.js';
import { listCards, type AgentCard } from './card.js';
import { fileAgentMemory } from './memory.js';
import { effectiveAgentVoicePerHourMax, voiceAgent, type AgentBody } from './runtime.js';
import { smartConfig } from './v3/smart.js';
import {
  effectiveLlmTurnsPerHour,
  effectiveVoicePerHourMax,
  parseSuperTurnsPolicy,
  superTurnsFactorFor,
  type SuperTurnsPolicy,
} from './voice-turns-budget.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');

const SUPER_POLICY: SuperTurnsPolicy = parseSuperTurnsPolicy({
  super_turns_factor: 2,
  grades: {
    super: ['route:gemini-openrouter', 'route:claude-acp'],
    high: ['route:grok'],
    base: ['route:grok'],
  },
  agents: {
    guardian: 'super',
    'judge-butler': 'super',
    'review-loop': 'super',
    brd: 'super',
    cos: 'super',
    dsp: 'super',
    'train-manager': 'high',
    'release-rocket': 'high',
    'run-doctor': 'high',
    'rail-canary': 'base',
    admin: 'base',
    'memory-steward': 'base',
  },
});

function makeCard(id: string, address: string, perHourMax: number): AgentCard {
  const baseCard = listCards(join(REPO_ROOT, 'graphs/loop-agents')).cards[0];
  if (!baseCard) throw new Error('expected at least one shipped v2 agent card under graphs/loop-agents');
  return {
    ...baseCard,
    id,
    address,
    name: address,
    voice: { ...baseCard.voice, perHourMax },
  };
}

describe('LOOP-VOICE-SUPER-TURNS E4 sim', () => {
  test('GUARDIAN shipped agent.yaml voice per_hour_max (12) is observed as 24 (policy × 2) in runtime, voiceAgent case, and guardianVoiceCards', async () => {
    const def = guardianDef({ dir: join(REPO_ROOT, 'graphs/loop-agents/guardian'), fresh: true });
    expect(def.source).toBe('agent.yaml');
    expect(def.voicePerHour).toBe(12);

    // 1. guardianVoiceCards observes GUARDIAN hourly voice turn ceiling = policy × 2 (12 × 2 = 24)
    const cards = guardianVoiceCards(def, '', null, SUPER_POLICY);
    expect(cards.perHour).toBe(24);

    // 2. runtime.ts effectiveAgentVoicePerHourMax + voiceAgentTurn observe 24 and record it on the voice case
    const guardianCard = makeCard('guardian', 'GUARDIAN', def.voicePerHour);
    expect(effectiveAgentVoicePerHourMax(guardianCard, undefined, SUPER_POLICY)).toBe(24);

    const root = mkdtempSync(join(tmpdir(), 'loop-voice-super-turns-'));
    try {
      const mem = fileAgentMemory(root, 'guardian', 'GUARDIAN');
      let seenPerHourInObserve = -1;
      const body: AgentBody = {
        observe: (ctx) => {
          seenPerHourInObserve = ctx.card.voice.perHourMax;
          return { kpi: 0, subjects: [], facts: ['all healthy'] };
        },
        plan: () => [],
        actions: {},
      };
      const res = await voiceAgent(
        {
          card: guardianCard,
          body,
          ports: {
            memory: mem,
            post: () => 1,
            beat: () => {},
            llm: { complete: async () => ({ text: JSON.stringify({ reply: 'GUARDIAN healthy', actions: [] }), model: 'claude/opus' }) },
          },
          now: new Date('2026-12-01T04:20:00Z'),
          situation: 'quiet',
          primer: 'primer',
          superTurnsPolicy: SUPER_POLICY,
        },
        { id: 101, from: 'OP', body: 'status?', at: '2026-12-01T04:20:00Z', channel: 'mail', kind: 'question' },
      );
      expect(res.folded).toBe(false);
      expect(seenPerHourInObserve).toBe(24);
      const voiceCase = mem.cases(10).find((c) => c.kind === 'voice');
      expect((voiceCase?.extra as { voicePerHourMax?: number } | undefined)?.voicePerHourMax).toBe(24);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('v3 smartConfig multiplies budget.llm_turns_per_hour by super_turns_factor for super agents while non-super stays ×1 and 0 stays 0', () => {
    const def = guardianDef({ dir: join(REPO_ROOT, 'graphs/loop-agents/guardian'), fresh: true });
    expect(def.compiled).not.toBeNull();
    const compiled = def.compiled!;
    const baseCfg = smartConfig(compiled, parseSuperTurnsPolicy({}));
    const superCfg = smartConfig(compiled, SUPER_POLICY);
    expect(baseCfg).not.toBeNull();
    expect(superCfg).not.toBeNull();
    expect(superCfg!.llmPerHour).toBe(baseCfg!.llmPerHour * 2);

    // Non-super agents keep ×1; super aliases (steward-mail -> cos, hand-steward -> dsp) get ×2.
    expect(superTurnsFactorFor('guardian', { policy: SUPER_POLICY })).toBe(2);
    expect(superTurnsFactorFor('judge-butler', { policy: SUPER_POLICY })).toBe(2);
    expect(superTurnsFactorFor('steward-mail', { address: 'COS', policy: SUPER_POLICY })).toBe(2);
    expect(superTurnsFactorFor('hand-steward', { address: 'DSP', policy: SUPER_POLICY })).toBe(2);
    expect(superTurnsFactorFor('train-manager', { policy: SUPER_POLICY })).toBe(1);
    expect(superTurnsFactorFor('admin', { policy: SUPER_POLICY })).toBe(1);
    expect(superTurnsFactorFor('admin', { voiceModel: 'super', policy: SUPER_POLICY })).toBe(2);

    // Budget 0 (voice off / deterministic only) stays 0 even for super agents; invalid policy fails closed to ×1.
    expect(effectiveVoicePerHourMax('guardian', 0, { policy: SUPER_POLICY })).toBe(0);
    expect(effectiveLlmTurnsPerHour('guardian', 0, { policy: SUPER_POLICY })).toBe(0);
    expect(effectiveVoicePerHourMax('guardian', 12, { policy: parseSuperTurnsPolicy({ super_turns_factor: -5, agents: { guardian: 'super' } }) })).toBe(12);
  });
});
