// BRD-UNKNOWN-NOT-ZERO: exercise the production file reader and supply verdict with isolated fake snapshots.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveSupplyPickable } from '../../../kit/supply-pickable/live.js';
import { formatPickable } from '../../../kit/supply-pickable/index.js';
import { supplySnapshotWhy } from '../../../loop-agent/v3/rights-turn-supply.js';
import { createRightsTurnBody, rightsTurnSpecOf, type RightsTurnDeps, type RightsTurnPull } from '../../../loop-agent/v3/rights-turn-kind.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { loadRights } from '../../../kit/agent-rights/index.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRD-UNKNOWN-NOT-ZERO',
  title: 'Unread idle supply remains unmeasured',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'unknown-idle');
    const candidates = join(root, 'loop-agents', 'fleet-conductor');
    const hands = join(root, 'idle-hands');
    mkdirSync(candidates, { recursive: true });
    mkdirSync(hands, { recursive: true });
    const at = '2026-12-20T00:00:00.000Z';
    const now = Date.parse(at);
    const writeCandidates = (capacity: object) => writeFileSync(join(candidates, 'candidates.json'), JSON.stringify({ at, capacity: { freeHosts: 0, ...capacity }, eligible: { '0.4.27': 10 }, 'needs-contract': [], supply: { at, read: true, pickable: 10 } }));
    const read = () => liveSupplyPickable(root, now, { floor: 1, freshMin: 10 });
    const brd = () => supplySnapshotWhy(root, { boards: () => ({ current: '0.4.27' }), readyOn: () => [] } as unknown as RightsTurnDeps, { boards: 1, priorities: [] } as unknown as RightsTurnPull, new Date(now), 10);
    const check = (ok: boolean, message: string) => ok ? null : simWorldFailure(message, message);
    writeCandidates({ room: 0 });
    // Missing or malformed hands cannot make a high pickable count look ample.
    for (const input of ['missing', 'broken']) {
      if (input === 'broken') writeFileSync(join(hands, 'last.json'), '{broken');
      const got = read();
      const line = formatPickable({ ...got, floor: got.pickableFloor });
      const failure = check(got.idleBodies?.idle === null && got.pickablePerIdle === null && line.includes('UNMEASURED') && !line.includes(' · ok') && brd().supply === null, `unread hands (${input}) must remain UNMEASURED, not ample: ${line}`);
      if (failure) return failure;
    }
    writeFileSync(join(hands, 'last.json'), JSON.stringify({ at, measures: { idleHands: 0 } }));
    writeCandidates({});
    const unknownRoom = read();
    const failure = check(unknownRoom.idleBodies?.idle === null && unknownRoom.pickablePerIdle === null && brd().supply === null, 'unread fleet room must remain unknown');
    if (failure) return failure;
    writeCandidates({ room: 0 });
    const zero = read();
    const zeroFailure = check(zero.idleBodies?.idle === 0 && zero.pickablePerIdle === 10 && brd().supply?.ratio === 1, 'measured zero remains zero with denominator one');
    if (zeroFailure) return zeroFailure;
    // U1: inject a broken snapshot at the real BRD body door, after a measured baseline.
    const card = loadCard('brd');
    const calls: string[] = [];
    const deps: RightsTurnDeps = {
      spec: () => rightsTurnSpecOf('brd'), table: ref => loadRights(ref),
      measure: () => 100, situation: () => '', tabLive: () => false, context: () => null,
      boards: () => ({ current: '0.4.27', next: '0.4.28' }), readyOn: () => [],
      llm: () => ({ async complete() { calls.push('brain'); return { text: JSON.stringify({ summary: 'Request supply', commands: [{ cmd: 'ask-dsp', cell: 'PICK-ME', why: 'Supply' }] }), model: 'fake/sim' }; } }),
      ports: { record: () => { calls.push('record'); return 'sim'; }, receipt: () => true, mail: () => { calls.push('mail'); return 1; }, eln: () => { calls.push('eln'); return { ok: true, out: '' }; } },
      post: () => 1,
    };
    const body = createRightsTurnBody({ stateRoot: root, card }, deps);
    const observe = () => withPolicies(card.policies, async () => body.observe({ now: new Date(now), card } as never));
    const agentPorts: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => 1, beat: () => {}, llm: null };
    const measured = await observe();
    const baselineFailure = check(measured.kpi === 1, `BRD baseline expected measured KPI 1, got ${JSON.stringify(measured)}`);
    if (baselineFailure) return baselineFailure;
    const baselineTick = await tickAgent(card, body, agentPorts, new Date(now));
    const activeFailure = check(baselineTick.kpi === 1 && baselineTick.kpiOk === true && baselineTick.acted.includes('rights-turn:supply:periodic') && calls.includes('brain') && calls.includes('mail'), `measured baseline must execute real action via fake port: ${JSON.stringify({ baselineTick, calls })}`);
    if (activeFailure) return activeFailure;
    writeFileSync(join(hands, 'last.json'), '{broken');
    const observation = await observe();
    const bodyFailure = check(observation.kpi === null && observation.facts.some(f => f.includes('pickable_per_idle 모름') && f.includes('idle hands snapshot or fleet capacity unread or stale')) && !observation.subjects.some(s => s.id === 'supply:periodic'), `BRD body must observe unknown, not ample: ${JSON.stringify(observation)}`);
    if (bodyFailure) return bodyFailure;
    const brokenTick = await tickAgent(card, body, agentPorts, new Date(now));
    const brokenTickFailure = check(brokenTick.kpi === null && brokenTick.kpiOk === null && !brokenTick.error, `BRD tick must report unknown for broken hands: ${JSON.stringify(brokenTick)}`);
    if (brokenTickFailure) return brokenTickFailure;
    writeFileSync(join(hands, 'last.json'), JSON.stringify({ at, measures: { idleHands: 0 } }));
    writeCandidates({});
    const roomTick = await tickAgent(card, body, agentPorts, new Date(now));
    const bothUnknownFailure = check(baselineTick.level === 'live' && baselineTick.kpi === 1 && baselineTick.kpiOk === true && baselineTick.acted.includes('rights-turn:supply:periodic') && calls.includes('brain') && calls.includes('mail') && brokenTick.kpi === null && brokenTick.kpiOk === null && !brokenTick.error && roomTick.kpi === null && roomTick.kpiOk === null && !roomTick.error, `live BRD ticks must execute the measured baseline and not mark either unread source ample: ${JSON.stringify({ baselineTick, brokenTick, roomTick, calls })}`);
    if (bothUnknownFailure) return bothUnknownFailure;
    const entryFailure = check(roomTick.kpi === null && roomTick.kpiOk === null && roomTick.kpiLine.includes('pickable_per_idle ?') && roomTick.kpiLine.includes('모름') && !roomTick.kpiLine.includes('충족') && !roomTick.error, `BRD entrypoint must report unread server capacity as unknown, not satisfied: ${JSON.stringify(roomTick)}`);
    if (entryFailure) return entryFailure;
    const liveFailure = check(baselineTick.level === 'live' && baselineTick.acted.includes('rights-turn:supply:periodic') && calls.includes('brain') && calls.includes('mail') && roomTick.level === 'live' && roomTick.kpi === null && roomTick.kpiOk === null && roomTick.kpiLine.includes('모름') && !roomTick.error, `synthetic missing capacity must reach a live BRD tick after a real action: ${JSON.stringify({ baselineTick, roomTick, calls })}`);
    if (liveFailure) return liveFailure;
    ctx.recorder.event('supply-unknown', { unreadHands: true, unreadRoom: true, measuredZero: true });
    return { ok: true };
  },
}];
