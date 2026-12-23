// GOAL-CODEX-NEAR-FULL-GETS-SHORT-WORK-PROOF — a nearly full account takes no new long job while another subscription can. Shipped policy, literal usage rows.
import { readFileSync } from 'node:fs';
import { brainFor, type BrainCandidate, type DoorFacts } from '../../../kit/brain-door/door.js';
import { brainDoorPolicyPath, parseBrainDoorPolicy } from '../../../kit/brain-door/policy.js';
import type { SimWorldScenario } from '../types.js';

const brain = (account: string): BrainCandidate => ({ id: account, provider: 'codex', family: 'gpt', accounts: [account], billing: 'subscription', model: 'terra', signin: null, probed: true });

/** Which account gets the work, with these used percents (null = nobody could read it). The first one named burns slowest, so by pace alone it is always first. */
export function whoGets(role: string, used: Record<string, number | null>, nearFull?: number): string {
  const text = readFileSync(brainDoorPolicyPath(), 'utf8');
  const policy = parseBrainDoorPolicy(nearFull === undefined ? text : text.replace(/^near_full:.*$/mu, `near_full: { percent: ${nearFull} }`)).policy!;
  const names = Object.keys(used), nowMs = Date.now();
  const facts: DoorFacts = { book: new Map(), curvePolicy: null, caps: {}, defaultCapPct: 95, usage: names.map(account => ({ provider: 'codex', account, usedPercent: used[account]!, status: 'ok' })),
    pace: Object.fromEntries(names.map((account, i) => [`codex:${account}`, { state: i ? 'even' : 'cold', ratio: i ? 0.9 : 0.4, endMs: nowMs + 100 * 3_600_000 }])) };
  const r = brainFor({ role, host: 'h', candidates: names.map(brain), nowMs, admit: () => null }, facts, policy);
  return r.ok ? r.id : 'nobody';
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CODEX-NEAR-FULL-GETS-SHORT-WORK-PROOF',
  title: 'A nearly full account gets short work only, while another subscription can take the long one',
  async run({ recorder }) {
    const seen = {
      mission: whoGets('implement', { team: 91, third: 82 }), hand: whoGets('hand-hard', { team: 91, third: 82 }), below: whoGets('implement', { team: 89, third: 82 }),
      review: whoGets('review', { team: 91, third: 82 }), everyone: whoGets('implement', { team: 91, third: 93 }), pastTheStop: whoGets('implement', { team: 96, third: 97 }),
      unread: whoGets('implement', { team: null, third: 82 }), moved: whoGets('implement', { team: 91, third: 82 }, 92),
    };
    recorder.event('brain.near-full', seen);
    const want = { mission: 'third', hand: 'third', below: 'team', review: 'team', everyone: 'team', pastTheStop: 'nobody', unread: 'team', moved: 'team' };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'A long job went to a nearly full account, or short work was kept from it', diff: JSON.stringify({ seen, want }) };
  },
}];
