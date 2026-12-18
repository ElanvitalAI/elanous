import { appendJsonl, missingOrgansPath, readMissingOrgans, writeContractFile, type ElanObservation } from '../../../kit/elan-resident/index.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentBody, AgentPorts, VoiceLlm } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-GAP-REVIEW-LOOP-FF871489C3149F49',
  title: 'Blocked reviewers leave three waiver targets available to the review-loop brain',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const card = loadCard('review-loop');
    const policy = loadReviewMixPolicy();
    const at = (min: number) => new Date(Date.parse('2026-12-18T00:00:00Z') + min * 60_000);
    const rows = [44253, 44264, 44292].map((pr, i) => ({
      pr, head: 'abc'[i]!.repeat(40), at: at(i - 10).toISOString(), event: 'decision', cls: 'review-required',
    }));
    const mail = new Map<string, string>();
    const calls: string[] = [];
    const body = createReviewLoopBody({ stateRoot, card }, {
      landRows: () => rows,
      decide: pr => decideReviewer({ pr, policy, signals: {
        codexLevel: 'L3', grokUsable: false, weeklyUsableAt: () => false, geminiBlocked: 'usage limit',
        failing: { 'agy-claude': 'usage limit', terra: 'unavailable', grok: 'usage limit', 'gemini-acp': 'usage limit', 'claude-acp': 'empty pool' },
        claude: { account: null, home: null, looked: [], unmeasured: false },
      } }),
      freeSlots: () => 3, result: () => null, alive: () => false, logTail: () => '',
      start: () => { throw new Error('No reviewer is available'); },
      release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true,
      post(key, to, message, kind) {
        if (to !== 'OP' || kind !== 'request') return false;
        calls.push(key);
        if (mail.has(key)) return null;
        mail.set(key, message);
        return mail.size;
      },
    });
    const tables: string[][] = [];
    const brain: VoiceLlm = {
      async complete(_system, prompt) {
        const table = prompt.split('## 고를 수 있는 것\n')[1]?.split('\n## ')[0] ?? '';
        const targets = [...table.matchAll(/^- waiver-card (\S+)/gmu)].map(m => m[1]!);
        tables.push(targets);
        return { model: 'sim', text: JSON.stringify(targets.length
          ? { picks: [{ action: 'waiver-card', target: targets[0], why: 'Request OP review' }], missing: [] }
          : { picks: [], missing: [{ organ: 'waiver-card', why: 'All reviewers blocked without a card target' }] }) };
      },
    };
    const ports: AgentPorts = {
      memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => 1, beat: () => {},
      elanOrgans: existence => ({
        agentId: card.id, existence, brain: () => brain,
        contract: { write: f => writeContractFile(stateRoot, f), missing: row => appendJsonl(missingOrgansPath(stateRoot), row) },
      }),
    };
    const tick = async (min: number, source = body) => (await supervisorTick(card, source, ports, at(min))).report;
    const missing = () => readMissingOrgans(stateRoot).filter(m => m.source === 'brain' && m.organ === 'waiver-card').length;
    const first = await tick(0);
    // Reproduce the old table after the one-per-head rule has already sent its cards.
    const withoutCards: AgentBody = { ...body, async observe(context) {
      const obs: ElanObservation = await body.observe(context);
      const facet = obs.elan!;
      return { ...obs, elan: { ...facet, organChoices: facet.organChoices?.filter(c => c.action !== 'waiver-card') } };
    } };
    // OP lost one request, but the loop still remembers sending it.
    mail.delete('review-loop:waiver:44253@aaaaaaaaaaaa');
    const gap = await tick(40, withoutCards);
    const before = missing();
    const heldCards = mail.size;
    const restored = await tick(80);
    // Fake OP accepts only a card addressed to the matching PR and head. Posting alone cannot clear a wait.
    for (const row of [...rows]) {
      const head = row.head.slice(0, 12);
      if (mail.get(`review-loop:waiver:${row.pr}@${head}`)?.includes(`#${row.pr} @${head}`)) {
        rows.push({ ...row, at: at(81).toISOString(), cls: 'ready' });
      }
    }
    const resolved = await tick(82);
    const observed = { tables, missing: [before, missing()], calls, cards: [heldCards, mail.size], acted: restored.acted,
      waiting: [first.kpi, gap.kpi, restored.kpi, resolved.kpi] };
    ctx.recorder.event('review-loop.waiver-recovery', observed);
    const expected = {
      tables: [[], ['44253@aaaaaaaaaaaa', '44264@bbbbbbbbbbbb', '44292@cccccccccccc']],
      missing: [1, 1],
      calls: ['review-loop:waiver:44253@aaaaaaaaaaaa', 'review-loop:waiver:44264@bbbbbbbbbbbb',
        'review-loop:waiver:44292@cccccccccccc', 'review-loop:waiver:44253@aaaaaaaaaaaa'],
      cards: [2, 3], acted: ['waiver-card:44253@aaaaaaaaaaaa'], waiting: [3, 3, 3, 0],
    };
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true }
      : simWorldFailure(JSON.stringify(observed), 'Waiver recovery mismatch');
  },
}];
