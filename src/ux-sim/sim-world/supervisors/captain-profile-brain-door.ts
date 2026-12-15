// Reproduce the 12-08 minih login expiry through the same captain core as the live organ.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrainCandidate } from '../../../kit/brain-door/door.js';
import { BrainDoor } from '../../../kit/brain-door/live.js';
import type { BrainFact } from '../../../kit/brain-door/ledger.js';
import { captainBrainTurn } from '../../../kit/elan-organ/captain-brain.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-PROFILE-BRAIN-DOOR',
  title: 'An expired captain brain is reported and the next door-selected provider answers',
  async run(ctx) {
    const candidates: BrainCandidate[] = [
      { id: 'claude-acp', provider: 'claude', model: 'opus', billing: 'subscription', accounts: [], signin: 'claude' },
      { id: 'terra', provider: 'codex', model: 'terra', billing: 'subscription', accounts: ['default'], signin: null },
    ];
    const reports: BrainFact[] = [];
    const asks: number[] = [];
    const spent: string[] = [];
    const live = new BrainDoor({
      ledgerPath: join(ctx.universeRoot, 'captain-brain-events.jsonl'),
      now: () => Date.now(),
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }),
      gradeSteps: () => [],
      append: fact => { reports.push(fact); appendFileSync(join(ctx.universeRoot, 'captain-brain-events.jsonl'), JSON.stringify(fact) + '\n'); },
    });
    const door: Parameters<typeof captainBrainTurn>[0] = {
      ask: input => { asks.push(input.tried?.length ?? 0); return live.ask(input); },
      report: input => live.report(input),
    };
    const result = await captainBrainTurn(door, candidates, 'elan-captain:sim', async choice => {
      spent.push(choice.id);
      if (choice.id === 'claude-acp') throw new Error('claude: session expired — not signed in');
      return { text: 'the convening text', model: choice.id };
    });
    if (JSON.stringify(spent) !== JSON.stringify(['claude-acp', 'terra']) || result.text !== 'the convening text' || result.model !== 'terra')
      return { ok: false, reason: 'the next provider did not answer after expiry', diff: JSON.stringify({ spent, result }) };
    if (reports.length !== 2 || reports[0]?.event !== 'brain-observed' || reports[0]?.route !== 'claude-acp' || reports[0]?.fact !== 'fail' || !['auth', 'expired'].includes(reports[0]?.class ?? '') || !reports[0]?.error?.includes('session expired') || reports[1]?.route !== 'terra' || reports[1]?.fact !== 'ok')
      return { ok: false, reason: 'door reports did not record classified failure and success', diff: JSON.stringify({ reports }) };
    const secondSpent: string[] = [];
    const second = await captainBrainTurn(door, candidates, 'elan-captain:sim', async choice => {
      secondSpent.push(choice.id);
      return { text: 'second answer', model: choice.id };
    });
    if (JSON.stringify(secondSpent) !== JSON.stringify(['terra']) || second.model !== 'terra' || second.text !== 'second answer')
      return { ok: false, reason: 'the next turn did not skip the held provider', diff: JSON.stringify({ secondSpent, second }) };
    if (JSON.stringify(asks) !== JSON.stringify([0, 1, 0]))
      return { ok: false, reason: 'door was not asked with a fresh tried list on the second turn', diff: JSON.stringify({ asks }) };
    // C3 — the door refusing (every candidate tried) is an error: no fixed-chain bypass.
    const refusalSpent: string[] = [];
    let refusalError: string | null = null;
    const refusalLive = new BrainDoor({
      ledgerPath: join(ctx.universeRoot, 'captain-brain-refusal-events.jsonl'),
      now: () => Date.now(),
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }),
      gradeSteps: () => [],
      append: fact => appendFileSync(join(ctx.universeRoot, 'captain-brain-refusal-events.jsonl'), JSON.stringify(fact) + '\n'),
    });
    try {
      await captainBrainTurn(refusalLive, candidates, 'elan-captain:sim', async choice => {
        refusalSpent.push(choice.id);
        throw new Error('sim: session expired');
      });
    } catch (error) { refusalError = error instanceof Error ? error.message : String(error); }
    if (refusalError === null || !refusalError.startsWith('captain brain unavailable') || !refusalError.includes('terra: '))
      return { ok: false, reason: 'a door refusal must surface as an error, never a bypass', diff: JSON.stringify({ refusalError, refusalSpent }) };
    if (JSON.stringify(refusalSpent) !== JSON.stringify(['claude-acp', 'terra']))
      return { ok: false, reason: 'the refusal scene must execute exactly the door order', diff: JSON.stringify({ refusalSpent }) };

    // C3 — an invalid door policy errors at door entry, before any candidate executes.
    const invalidPolicyDoor = new BrainDoor({
      ledgerPath: join(ctx.universeRoot, 'captain-brain-policy-events.jsonl'),
      now: () => Date.now(),
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }),
      gradeSteps: () => [],
      append: () => {},
    });
    invalidPolicyDoor.policy = () => ({ policy: null, errors: ['sim policy invalid'] });
    const policySpent: string[] = [];
    let policyError: string | null = null;
    try {
      await captainBrainTurn(invalidPolicyDoor, candidates, 'elan-captain:sim', async choice => {
        policySpent.push(choice.id);
        return { text: 'must not run', model: choice.id };
      });
    } catch (error) { policyError = error instanceof Error ? error.message : String(error); }
    if (policyError === null || !policyError.includes('brain-door.yaml invalid: sim policy invalid'))
      return { ok: false, reason: 'an invalid door policy must error at door entry', diff: JSON.stringify({ policyError }) };
    if (policySpent.length !== 0)
      return { ok: false, reason: 'an invalid door policy must not execute any candidate', diff: JSON.stringify({ policySpent }) };

    ctx.recorder.event('captain.brain-door', { routes: spent, secondRoutes: secondSpent, reported: reports.map(r => r.route), answeredOn: result.model, reasked: asks.length,
      c3RefusalError: refusalError, c3RefusalRoutes: refusalSpent, c3PolicyError: policyError });
    return { ok: true };
  },
}];
