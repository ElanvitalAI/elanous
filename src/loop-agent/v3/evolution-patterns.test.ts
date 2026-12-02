import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentCard } from '../card.js';
import { agentHome, fileAgentMemory } from '../memory.js';
import {
  createEvolutionProposal,
  decideEvolutionProposal,
  fileEvolutionProposalStore,
  loadLoopAgentPatternsPolicy,
  measureActiveProposals,
  PROPOSAL_INBOX_VERBS,
  verifyEvolutionProposal,
} from './evolution-patterns.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function makeCard(): AgentCard {
  return {
    id: 'land-steward',
    name: 'Land Steward',
    address: 'loop:land-steward',
    role: 'steward',
    temperament: 'calm',
    values: ['throughput'],
    subject: 'open-prs',
    supervisor: 'TC',
    goal: 'Keep landing throughput healthy',
    kpi: { name: 'lands_per_hour', unit: 'pr/h', target: 10, dir: 'at_least' },
    doneWhen: ['lands_per_hour >= 10'],
    rights: { actions: ['refresh', 'pregate', 'hold'], neverAuto: ['force-push'], maxPerTick: 4, cooldownMin: 15 }, // 출처: 내부 문서 `LOOP-AGENT`
    wake: { events: ['pr.ready'], maxWaitMin: 10 }, // 출처: 내부 문서 `LOOP-AGENT`
    heartbeatEveryMin: 30,
    voice: { perHourMax: 12, role: 'steward' },
    escalateAfterMin: 60,
    soulText: '',
    focus: '',
    startLevel: 'live',
  };
}

function makeEnv() {
  const root = mkdtempSync(join(tmpdir(), 'loop-patterns-adopt-'));
  temps.push(root);
  const card = makeCard();
  const mem = fileAgentMemory(root, card.id, card.supervisor);
  const store = fileEvolutionProposalStore(agentHome(root, card.id));
  return { root, card, mem, store };
}

describe('LOOP-AGENT-PATTERNS-ADOPT (② 4-verb inbox · ③ maker≠checker · ④ hypothesis + auto-rollback)', () => {
  const policy = loadLoopAgentPatternsPolicy();
  const T0 = new Date('2026-12-01T00:00:00.000Z');

  test('policy declares all 4 LangChain agent-inbox verbs (approve · edit · reply · ignore)', () => {
    expect(PROPOSAL_INBOX_VERBS).toEqual(['approve', 'edit', 'reply', 'ignore']);
    expect(policy.verbs).toEqual(['approve', 'edit', 'reply', 'ignore']);
  });

  test('③ maker≠checker: refuses self-verification by same actor or same model; accepts distinct model or judge-butler', () => {
    const { card, mem, store } = makeEnv();
    const created = createEvolutionProposal(
      store,
      {
        agent: card.id,
        card,
        currentPolicy: mem.policy(),
        proposer: { actor: 'loop:land-steward', model: 'model-alpha' },
        title: 'Reduce cooldown to 10m to lift landing throughput',
        overlay: { key: 'rights.cooldown_min', value: 10 },
        hypothesis: {
          claim: 'Lower cooldown from 15m to 10m increases lands_per_hour by >= 2',
          kpi: 'lands_per_hour',
          direction: 'at_least',
          baseline: 8,
          expectedDelta: 2,
          regressionLimit: 1,
          windowMin: 60,
          minSamples: 3, // 출처: 내부 문서 `LOOP-AGENT`
        },
        now: T0,
      },
      policy,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const pid = created.proposal.id;

    // Approving before verification is refused fail-closed.
    const earlyApprove = decideEvolutionProposal(store, mem, card, pid, { verb: 'approve', by: 'TC' }, T0, policy);
    expect(earlyApprove.ok).toBe(false);

    // Same actor cannot verify its own proposal.
    const sameActor = verifyEvolutionProposal(
      store,
      pid,
      { checker: { actor: 'loop:land-steward', model: 'model-beta' }, passed: true, reason: 'self ok', now: T0 },
      policy,
    );
    expect(sameActor.ok).toBe(false);
    if (!sameActor.ok) expect(sameActor.why).toContain('self-verification forbidden');

    // Different actor but SAME model is blocked (anti self-grading bias).
    const sameModel = verifyEvolutionProposal(
      store,
      pid,
      { checker: { actor: 'loop:train-manager', model: 'model-alpha' }, passed: true, reason: 'same model', now: T0 },
      policy,
    );
    expect(sameModel.ok).toBe(false);
    if (!sameModel.ok) expect(sameModel.why).toContain('same-model');

    // Distinct model passes verification.
    const distinctModel = verifyEvolutionProposal(
      store,
      pid,
      { checker: { actor: 'loop:reviewer', model: 'model-beta' }, passed: true, reason: 'independent check ok', now: T0 },
      policy,
    );
    expect(distinctModel.ok).toBe(true);
    if (distinctModel.ok) expect(distinctModel.basis).toBe('distinct-model');

    // judge-butler independent role also passes verification.
    const created2 = createEvolutionProposal(
      store,
      {
        agent: card.id,
        card,
        currentPolicy: mem.policy(),
        proposer: { actor: 'loop:land-steward', model: 'model-alpha' },
        title: 'Raise max_per_tick to 6',
        overlay: { key: 'rights.max_per_tick', value: 6 },
        hypothesis: {
          claim: 'Raising max_per_tick increases lands_per_hour',
          kpi: 'lands_per_hour',
          direction: 'at_least',
          baseline: 8,
          expectedDelta: 1,
          regressionLimit: 1,
          windowMin: 60,
          minSamples: 2, // 출처: 내부 문서 `LOOP-AGENT`
        },
        now: T0,
      },
      policy,
    );
    expect(created2.ok).toBe(true);
    if (!created2.ok) return;
    const jb = verifyEvolutionProposal(
      store,
      created2.proposal.id,
      { checker: { actor: 'judge-butler', role: 'judge-butler' }, passed: true, reason: 'butler verified', now: T0 },
      policy,
    );
    expect(jb.ok).toBe(true);
    if (jb.ok) expect(jb.basis).toBe('independent-role');
  });

  test('② 4 inbox verbs: reply keeps open · edit resets verification & updates overlay · ignore mutes · approve activates overlay', () => {
    const { card, mem, store } = makeEnv();
    const baseHyp = {
      claim: 'Tighter cooldown improves throughput',
      kpi: 'lands_per_hour',
      direction: 'at_least' as const,
      baseline: 8,
      expectedDelta: 2,
      regressionLimit: 1,
      windowMin: 60,
      minSamples: 2, // 출처: 내부 문서 `LOOP-AGENT`
    };

    const p1 = createEvolutionProposal(
      store,
      {
        agent: card.id,
        card,
        currentPolicy: mem.policy(),
        proposer: { actor: 'loop:land-steward', model: 'model-alpha' },
        title: 'Adjust cooldown to 5m',
        overlay: { key: 'rights.cooldown_min', value: 5 },
        hypothesis: baseHyp,
        now: T0,
      },
      policy,
    );
    expect(p1.ok).toBe(true);
    if (!p1.ok) return;

    // reply: adds message without approving/dismissing
    const replied = decideEvolutionProposal(
      store,
      mem,
      card,
      p1.proposal.id,
      { verb: 'reply', by: 'TC', replyText: '5m feels too aggressive, try 10m?' },
      T0,
      policy,
    );
    expect(replied.ok).toBe(true);
    if (replied.ok) {
      expect(replied.proposal.status).toBe('replied');
      expect(replied.proposal.inboxHistory).toHaveLength(1);
    }

    // edit: changes overlay from 5 -> 10 and resets verification to pending
    const edited = decideEvolutionProposal(
      store,
      mem,
      card,
      p1.proposal.id,
      { verb: 'edit', by: 'TC', overlay: { key: 'rights.cooldown_min', value: 10 }, note: 'safer bound' },
      T0,
      policy,
    );
    expect(edited.ok).toBe(true);
    if (edited.ok) {
      expect(edited.proposal.overlay.value).toBe(10);
      expect(edited.proposal.verification.status).toBe('pending');
    }

    // Verify with judge-butler then approve
    const ver = verifyEvolutionProposal(
      store,
      p1.proposal.id,
      { checker: { actor: 'judge-butler', role: 'judge-butler' }, passed: true, reason: 'bounded ok', now: T0 },
      policy,
    );
    expect(ver.ok).toBe(true);

    const approved = decideEvolutionProposal(
      store,
      mem,
      card,
      p1.proposal.id,
      { verb: 'approve', by: 'TC', note: 'ship edited 10m' },
      T0,
      policy,
    );
    expect(approved.ok).toBe(true);
    if (approved.ok) {
      expect(approved.proposal.status).toBe('active');
      expect(approved.proposal.overlayPath).toBeTruthy();
      expect(existsSync(approved.proposal.overlayPath!)).toBe(true);
      expect(mem.policy().values['rights.cooldown_min']).toBe(10);
    }

    // ignore: dismisses another proposal without touching policy
    const p2 = createEvolutionProposal(
      store,
      {
        agent: card.id,
        card,
        currentPolicy: mem.policy(),
        proposer: { actor: 'loop:land-steward', model: 'model-alpha' },
        title: 'Noisy proposal to ignore',
        overlay: { key: 'voice.per_hour_max', value: 20 },
        hypothesis: baseHyp,
        now: T0,
      },
      policy,
    );
    expect(p2.ok).toBe(true);
    if (!p2.ok) return;
    const ignored = decideEvolutionProposal(
      store,
      mem,
      card,
      p2.proposal.id,
      { verb: 'ignore', by: 'TC', note: 'not needed' },
      T0,
      policy,
    );
    expect(ignored.ok).toBe(true);
    if (ignored.ok) expect(ignored.proposal.status).toBe('ignored');
    expect(mem.policy().values['voice.per_hour_max']).toBeUndefined();
  });

  test('④ hypothesis + KPI window measurement: regression auto-removes overlay and restores prior policy; confirmed hypothesis keeps overlay', () => {
    const { card, mem, store } = makeEnv();
    // Seed an initial policy value so we prove rollback restores it cleanly.
    mem.writePolicy({ values: { 'rights.cooldown_min': 15 }, disabled: [], focus: 'baseline' });

    // Proposal A: will regress -> automatic overlay rm + policy restore
    const pA = createEvolutionProposal(
      store,
      {
        agent: card.id,
        card,
        currentPolicy: mem.policy(),
        proposer: { actor: 'loop:land-steward', model: 'model-alpha' },
        title: 'Aggressive cooldown 5m',
        overlay: { key: 'rights.cooldown_min', value: 5 },
        hypothesis: {
          claim: 'Cooldown 5m increases lands_per_hour >= 10',
          kpi: 'lands_per_hour',
          direction: 'at_least',
          baseline: 8,
          expectedDelta: 2,
          regressionLimit: 1,
          windowMin: 60,
          minSamples: 2, // 출처: 내부 문서 `LOOP-AGENT`
        },
        now: T0,
      },
      policy,
    );
    expect(pA.ok).toBe(true);
    if (!pA.ok) return;
    verifyEvolutionProposal(
      store,
      pA.proposal.id,
      { checker: { actor: 'judge-butler', role: 'judge-butler' }, passed: true, reason: 'ok', now: T0 },
      policy,
    );
    const actA = decideEvolutionProposal(store, mem, card, pA.proposal.id, { verb: 'approve', by: 'TC' }, T0, policy);
    expect(actA.ok).toBe(true);
    if (!actA.ok) return;
    const overlayA = actA.proposal.overlayPath!;
    expect(existsSync(overlayA)).toBe(true);
    expect(mem.policy().values['rights.cooldown_min']).toBe(5);

    // Sample 1 at +10m: regressed value 6.0 (only 1/2 samples -> still pending)
    const m1 = measureActiveProposals(store, mem, card, { lands_per_hour: 6 }, new Date(T0.getTime() + 10 * 60_000), policy);
    expect(m1.pending).toEqual([pA.proposal.id]);
    expect(existsSync(overlayA)).toBe(true);

    // Sample 2 at +20m: regressed value 6.0 -> avg 6.0 < 8 - 1 = 7 -> AUTO ROLLBACK (overlay rm + policy restored)
    const m2 = measureActiveProposals(store, mem, card, { lands_per_hour: 6 }, new Date(T0.getTime() + 20 * 60_000), policy);
    expect(m2.rolledBack).toEqual([pA.proposal.id]);
    expect(existsSync(overlayA)).toBe(false);
    expect(mem.policy().values['rights.cooldown_min']).toBe(15);
    expect(store.get(pA.proposal.id)?.outcome?.overlayRemoved).toBe(true);

    // Proposal B: meets hypothesis at window close -> kept & overlay preserved
    const T1 = new Date(T0.getTime() + 30 * 60_000);
    const pB = createEvolutionProposal(
      store,
      {
        agent: card.id,
        card,
        currentPolicy: mem.policy(),
        proposer: { actor: 'loop:land-steward', model: 'model-alpha' },
        title: 'Moderate max_per_tick 6',
        overlay: { key: 'rights.max_per_tick', value: 6 },
        hypothesis: {
          claim: 'max_per_tick 6 increases lands_per_hour >= 10',
          kpi: 'lands_per_hour',
          direction: 'at_least',
          baseline: 8,
          expectedDelta: 2,
          regressionLimit: 1,
          windowMin: 30,
          minSamples: 2, // 출처: 내부 문서 `LOOP-AGENT`
        },
        now: T1,
      },
      policy,
    );
    expect(pB.ok).toBe(true);
    if (!pB.ok) return;
    verifyEvolutionProposal(
      store,
      pB.proposal.id,
      { checker: { actor: 'loop:auditor', model: 'model-beta' }, passed: true, reason: 'distinct model ok', now: T1 },
      policy,
    );
    const actB = decideEvolutionProposal(store, mem, card, pB.proposal.id, { verb: 'approve', by: 'TC' }, T1, policy);
    expect(actB.ok).toBe(true);
    if (!actB.ok) return;
    const overlayB = actB.proposal.overlayPath!;

    measureActiveProposals(store, mem, card, { lands_per_hour: 11 }, new Date(T1.getTime() + 15 * 60_000), policy);
    const mDone = measureActiveProposals(store, mem, card, { lands_per_hour: 11 }, new Date(T1.getTime() + 30 * 60_000), policy);
    expect(mDone.kept).toEqual([pB.proposal.id]);
    expect(existsSync(overlayB)).toBe(true);
    expect(mem.policy().values['rights.max_per_tick']).toBe(6);
  });
});
