// FLEET-READY-GOAL-IN-REFILL — a goal that brings its own text and contract is taken in, made ready, and placed by the next refill.
// Fake outside = the fleet's servers, the clock, the brain and the launch (fleet-place-in-two-minutes).
// Real code = nodeRefill, refillLoop, refillWhy, takeQueuedGoals, writeGoalRow, nodeWrite, nodeVerify, nodePlace.
import { queueGoalWrite, goalQueueFiles } from '../../../kit/fleet-conductor/goal-queue.js';
import { loadGoalSizePolicy } from '../../../kit/fleet-conductor/core-edge-split.js';
import { runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeRefill, refillLoop } from '../../../kit/fleet-conductor/refill.js';
import { turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { type GoalContract } from '../../../kit/goal-contract/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './fleet-place-in-two-minutes.js';

const T0 = Date.parse('2026-12-23T07:00:00Z');
const CONTRACT: GoalContract = {
  contract: 'goal-contract@1',
  edges: [{ id: 'E1', case: 'empty input', expect: 'pinned', proof: { kind: 'sim', ref: 'fleet/FLEET-READY-GOAL-IN-REFILL', status: 'exists' } }],
  sim: { device: 'fleet', status: 'exists' },
  core: [{ id: 'C1', claim: 'The goal is placed by refill', security4: 'none', proof: { kind: 'sim', ref: 'fleet/FLEET-READY-GOAL-IN-REFILL', status: 'exists' } }],
  universe: [{ id: 'U1', universe: 'test', event: 'Submit a ready goal while no whole round runs', proof: { kind: 'sim', ref: 'fleet/FLEET-READY-GOAL-IN-REFILL', status: 'exists' } }],
};

const routedGoal = (id: string, extra: Record<string, unknown> = {}) => ({
  id, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0',
  title: `${id} title`, done: `${id} done`, route: 'goal' as const, why: 'queued',
  status: 'routed', attempts: 0, at: new Date(T0).toISOString(), triedHosts: [] as string[],
  files: [`src/${id}.ts`], ...extra,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-READY-GOAL-IN-REFILL',
  title: 'a goal that brings its own text and contract is taken in, made ready, and placed by the next refill',
  async run(ctx) {
    const fail = (why: string, x?: unknown) => simWorldFailure(x === undefined ? why : `${why} · ${JSON.stringify(x).slice(0, 400)}`);

    // C1 · an external goal with a contract arrives as `routed`, no whole round runs, and the next refill places it.
    // Also verify mergedFiles is read before the turn (not inside) and brain is never called.
    const c1 = world(ctx.universeRoot, 'c1', {
      goals: [routedGoal('G-EXT', { external: true, contract: { ...CONTRACT, goal: 'G-EXT' }, title: 'Fix #49350', done: 'src/G-EXT.ts passes' }) as never],
      batches: [],
    });
    let brainCalls = 0;
    const mergedWhere: string[] = [];
    Object.assign(c1.d('t').ports, {
      brain: async () => { brainCalls++; return 'brief'; },
      mergedFiles: () => { mergedWhere.push(turnHolder(c1) ? 'inside' : 'before'); return ['src/G-EXT.ts']; },
    });
    let r = await c1.refill(1);
    if (r.outcome !== 'placed' || c1.seen.launched.join() !== 'h1:G-EXT') return fail('C1: external goal not placed by refill', { r, launched: c1.seen.launched });
    if (c1.goals()['G-EXT']?.status !== 'placed') return fail('C1: ledger status not placed', c1.goals()['G-EXT']);
    if (brainCalls !== 0) return fail('C1: refill called brain', brainCalls);
    if (mergedWhere.some(w => w !== 'before')) return fail('C1: mergedFiles called inside turn', mergedWhere);
    const c1Ev = c1.events('refill').at(-1);
    if (c1Ev?.taken !== 0 || c1Ev?.ready !== 1) return fail('C1: refill event missing taken/ready counts', c1Ev);

    // C2 · a goal waits as a file in the goal queue; the next refill takes it in and places it without waiting for roomSec.
    const c2 = world(ctx.universeRoot, 'c2', { goals: [], batches: [] });
    queueGoalWrite(c2.dir, {
      at: new Date(T0).toISOString(),
      id: 'G-QUEUED',
      op: 'launch',
      retry: false,
      keepHosts: false,
      row: routedGoal('G-QUEUED', { external: true, contract: { ...CONTRACT, goal: 'G-QUEUED' } }) as never,
    });
    if (goalQueueFiles(c2.dir) !== 1) return fail('C2: queue file not written');
    const pol = c2.d('q').policy.refill;
    const loop = await refillLoop(() => c2.d('q', 1), { ...pol, loopSec: 0.4, everySec: 0.05, roomSec: 3600 });
    if (loop.outcome !== 'ok' || c2.seen.launched.join() !== 'h1:G-QUEUED') return fail('C2: queued goal not placed by refillLoop', { loop, launched: c2.seen.launched });
    if (goalQueueFiles(c2.dir) !== 0) return fail('C2: queue file not settled');
    const c2Ev = c2.events('refill').at(-1);
    if (c2Ev?.taken !== 1 || c2Ev?.ready !== 1) return fail('C2: refill event missing taken/ready counts', c2Ev);

    // E1 · a goal without a contract and without a template is refused with today's words, is not placed, and starts no pass again and again.
    const e1 = world(ctx.universeRoot, 'e1', {
      goals: [routedGoal('G-NOCONTRACT', { external: true }) as never],
      batches: [],
    });
    r = await e1.refill(1);
    if (r.outcome !== 'none' || e1.seen.launched.length !== 0) return fail('E1: contractless goal was placed', { r, launched: e1.seen.launched });
    const badRow = e1.goals()['G-NOCONTRACT'];
    if (badRow?.status !== 'card' || !badRow.why?.startsWith('goal contract: ')) return fail('E1: wrong refusal status or words', badRow);
    const second = await e1.refill(2);
    if (second.outcome !== 'none' || e1.events('refill').length !== 1) return fail('E1: refused goal started another pass', { second, events: e1.events('refill') });

    // E2 · a refill and a whole round meet; the goal is launched once.
    const e2 = world(ctx.universeRoot, 'e2', {
      goals: [routedGoal('G-MEET', { external: true, contract: { ...CONTRACT, goal: 'G-MEET' } }) as never],
      batches: [],
    });
    await runConductorNode('read', e2.d('main'));
    await runConductorNode('route', e2.d('main', 1));
    r = await e2.refill(1);
    if (r.outcome !== 'placed' || e2.seen.launched.join() !== 'h1:G-MEET') return fail('E2: refill did not place G-MEET during round', { r, launched: e2.seen.launched });
    for (const node of ['write', 'verify', 'execution', 'place']) await runConductorNode(node, e2.d('main', 2));
    if (e2.seen.launched.length !== 1 || e2.goals()['G-MEET']?.status !== 'placed') return fail('E2: round launched G-MEET a second time', e2.seen.launched);

    // E3 · a goal that needs a brain stays `routed`; the brain port is not called by the refill.
    const e3 = world(ctx.universeRoot, 'e3', {
      goals: [routedGoal('G-BRAIN', { contract: { ...CONTRACT, goal: 'G-BRAIN' } }) as never],
      batches: [],
    });
    let e3Brain = 0;
    Object.assign(e3.d('b').ports, { brain: async () => { e3Brain++; return 'brief'; } });
    r = await e3.refill(1);
    if (r.outcome !== 'none' || e3Brain !== 0 || e3.goals()['G-BRAIN']?.status !== 'routed') {
      return fail('E3: refill touched or called brain for a brain-needing goal', { r, e3Brain, goal: e3.goals()['G-BRAIN'] });
    }

    // E4 · a goal that is cut into a core goal and edge cells needs the board, so it stays for the round.
    const e4 = world(ctx.universeRoot, 'e4', { goals: [routedGoal('G-BIG', { external: true, contract: { ...CONTRACT, goal: 'G-BIG',
      core: Array.from({ length: 9 }, (_, i) => ({ ...CONTRACT.core[0]!, id: `C${i + 1}` })), edges: Array.from({ length: 9 }, (_, i) => ({ ...CONTRACT.edges[0]!, id: `E${i + 1}` })) } }) as never], batches: [] });
    const withSize = { ...e4.d('big'), goalSize: loadGoalSizePolicy() };
    const big = await nodeRefill(withSize, []);
    if (big.outcome !== 'none' || e4.goals()['G-BIG']?.status !== 'routed') return fail('E4: a goal to be split was taken by the refill', { big, goal: e4.goals()['G-BIG']?.status });

    ctx.recorder.event('refill:ready-goal', { c1: c1Ev, c2: c2Ev, e1: badRow.why, e2: e2.seen.launched, e3: e3.goals()['G-BRAIN']?.status });
    return { ok: true };
  },
}];
