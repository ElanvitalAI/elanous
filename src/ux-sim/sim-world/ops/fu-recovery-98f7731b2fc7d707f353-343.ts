// FU-RECOVERY-98F7731B2FC7D707F353-343 — an open review shortage is one incident, not a new count per hot tick.
import { failures, promoteRepeatFailures } from '../../../kit/failure-inbox/index.js';
import { reviewFleet } from '../../../kit/review-loop/fleet.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime-types.js';
import { createReviewLoopBody } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const LINE = 'REVIEW fleet unavailable for review';
// Failure 98F7731B2FC7D707F353 evidence, not a value read back from the product.
const WAIT_MIN = 110.03803333333333;
const BLOCKED_PICKS = 0;
const PR = 343;
const INCIDENT = '98F7731B2FC7D707F353';

/** The review loop's fleet check, against an empty review room, for one hot wait. */
export async function openReviewShortage(ctx: SimWorldScenarioContext) {
  const root = ctx.universeRoot;
  const card = loadCard('review-loop');
  const t0 = Date.parse('2026-12-23T02:00:00Z');
  const since = new Date(t0 - WAIT_MIN * 60_000).toISOString();
  const head = 'c'.repeat(40);
  const ports: AgentPorts = {
    memory: fileAgentMemory(root, card.id, card.supervisor),
    post: () => null, beat() {}, speak() {}, llm: null,
  };
  const first = (await supervisorTick(card, createReviewLoopBody({ stateRoot: root, card }, {
    fleetRoom: () => ({ review: [], judge: [] }),
    landRows: () => [{ pr: PR, head, at: since, event: 'decision', cls: 'review-required' }],
    freeSlots: () => 2,
    decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {},
      claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'terra' }),
    result: () => null, alive: () => true, logTail: () => '',
    start: () => ({ ok: true, token: 'local', pid: 1 }),
    release() {}, heartbeat() {}, stop: () => true, writeTriage: () => true, post: () => null,
  }), ports, new Date(t0))).report;
  const open = () => failures(root).filter(f => f.line === LINE && f.closed === undefined);
  const opened = open()[0];
  // Later hot ticks of the same wait. The loop itself skips an unchanged wait; the fleet check does not.
  // Each check is one minute later, so its evidence names a larger wait than the one first reported.
  const later: string[] = [];
  for (let i = 1; i <= 3; i++) {
    await reviewFleet(root, t0 + i * 60_000, [{ since }], BLOCKED_PICKS, () => ({ review: [], judge: [] }), 2)?.act();
    later.push(open()[0]?.evidence ?? '');
  }
  const again = open()[0];
  const promoted: string[] = [];
  promoteRepeatFailures(root, t0 + 10 * 60_000, (_row, cell) => { promoted.push(cell.id); return cell.id; });
  return {
    fleetScale: first.acted.includes('fleet-scale:queues'),
    id: again?.id ?? '',
    firstEvidence: opened?.evidence ?? '',
    latestEvidence: again?.evidence ?? '',
    laterEvidence: later,
    firstCount: opened?.count ?? 0,
    openRows: open().length,
    count: again?.count ?? 0,
    observations: again?.observationRevision ?? 0,
    structural: again?.structCell ?? null,
    promoted,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-98F7731B2FC7D707F353-343',
  title: 'An open review shortage stays one incident across hot ticks',
  async run(ctx) {
    const seen = await openReviewShortage(ctx);
    ctx.recorder.event('review-shortage-once', seen);
    ctx.recorder.event('simkit.metric', { tasks: 1, completed: seen.count === 1 && seen.promoted.length === 0 ? 1 : 0, hints: 0, calls: 4, costUsd: 0, timeMs: 0 });
    if (!seen.fleetScale) return simWorldFailure(JSON.stringify(seen), 'The review loop did not report the empty fleet');
    if (!seen.id.startsWith(INCIDENT + '-')) return simWorldFailure(seen.id, 'The shortage is not incident ' + INCIDENT);
    // An observation keeps the latest measurement. Three minutes later the same wait is WAIT_MIN + 3.
    const grew = WAIT_MIN + 3;
    if (!seen.latestEvidence.includes('Review 1 p50 ' + grew + 'm') || !seen.latestEvidence.includes('Blocked picks ' + BLOCKED_PICKS))
      return simWorldFailure(seen.latestEvidence, 'The shortage evidence is not the reported review wait');
    if (seen.laterEvidence.length !== 3 || seen.laterEvidence[0] === seen.firstEvidence)
      return simWorldFailure(JSON.stringify(seen.laterEvidence), 'A later hot tick did not observe the same open shortage');
    if (seen.firstCount !== 1 || seen.openRows !== 1 || seen.count !== 1 || seen.observations !== 3)
      return simWorldFailure(JSON.stringify(seen), 'An open review shortage was counted again on a later hot tick');
    if (seen.structural !== null || seen.promoted.length !== 0)
      return simWorldFailure(JSON.stringify(seen), 'Recounting an open review shortage minted a structural cell');
    return { ok: true };
  },
}];
