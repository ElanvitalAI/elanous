// Partial evidence: an undecided quiet debate must not be marked done.
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { runPattern } from '../../../kit/union-spec/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-DEBATE-ENDS-IN-A-DECISION',
  title: 'An undecided debate is not done',
  async run(ctx) {
    const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'debate' }, spec: {
      goal: 'Compare explanations', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } },
      topology: { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 6, decide: 'evidence' },
    } }));
    if (Array.isArray(spec)) return simWorldFailure('expected valid spec', `observed ${JSON.stringify(spec)}`);
    const result = await runPattern(spec, { now: () => 0, record() {}, async launch() { return { ok: true, output: '{"answer":"nothing","newFacts":[]}' }; } });
    ctx.recorder.event('undecided', { reason: result.debate?.reason, endReason: result.endReason });
    if (result.debate?.reason !== 'nothing-new' || result.endReason !== 'failed') {
      return simWorldFailure('expected nothing-new and failed', `observed ${result.debate?.reason} and ${result.endReason}`);
    }
    if (spec.spec.topology.pattern !== 'group-chat') return simWorldFailure('expected group chat', 'observed another topology');
    spec.spec.topology.members.push({ name: 'c', body: 'checker' });
    const calls: string[] = [];
    const resilient = await runPattern(spec, { now: () => 0, record() {}, async launch({ task }) {
      calls.push(task.taskId);
      if (task.taskId === 'debate-1') return { ok: true, output: '{"answer":"A","newFacts":["evidence"]}' };
      if (task.taskId.startsWith('debate-2')) return { ok: true, output: 'not json' };
      if (task.taskId.startsWith('debate-3')) throw Error('interrupted');
      return { ok: true, output: '{"answer":"A wins","newFacts":[],"decision":{"choice":"A","evidence":"evidence","openDoubt":"B may be right"}}' };
    } });
    const observed = JSON.stringify({ calls, endReason: resilient.endReason, debate: resilient.debate });
    const expected = '{"calls":["debate-1","debate-2","debate-2-retry","debate-3","debate-3-retry","debate-4"],"endReason":"done","debate":{"reason":"decision","turns":4,"decision":{"choice":"A","evidence":"evidence","openDoubt":"B may be right"}}}';
    if (observed !== expected) return simWorldFailure(`expected ${expected}; observed ${observed}`, 'broken-turn decision mismatch');
    return { ok: true };
  },
}, {
  id: 'SIX-WAYS-A-DEBATE-ENDS-IN-A-DECISION-REST-OPEN',
  title: 'A debate closes with a decision or an honest unresolved record',
  async run(ctx) {
    const make = (maxTurns = 6, wall = '1s') => {
      const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'debate-rest-open' }, spec: {
        goal: 'Choose the safer explanation', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } },
        topology: { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }, { name: 'c', body: 'checker' }], chair: 'a', maxTurns, decide: 'evidence' },
        budgets: { wall, gbHours: 1, members: 3, pace: { maxShare: 1 } }, failure: { retry: 1, ladderUp: 0 },
      } }));
      if (Array.isArray(spec)) throw Error(JSON.stringify(spec));
      return spec;
    };
    const c1 = make();
    const calls: string[] = [];
    const decision = await runPattern(c1, { now: () => 0, record() {}, async launch({ task }) {
      calls.push(task.taskId);
      if (task.taskId === 'debate-1') return { ok: true, output: '{"answer":"A","newFacts":["evidence"]}' };
      if (task.taskId.startsWith('debate-2')) return { ok: true, output: 'not json' };
      if (task.taskId.startsWith('debate-3')) throw Error('member dropped out');
      return { ok: true, output: '{"answer":"A wins","newFacts":[],"decision":{"choice":"A","evidence":"evidence","openDoubt":"B may be right"}}' };
    } });
    if (JSON.stringify(calls) !== JSON.stringify(['debate-1', 'debate-2', 'debate-2-retry', 'debate-3', 'debate-3-retry', 'debate-4']) || JSON.stringify(decision.attempts.map(a => a.name)) !== JSON.stringify(['a', 'b', 'b', 'c', 'c', 'a']) || decision.endReason !== 'done' || decision.debate?.decision?.choice !== 'A' || decision.debate.decision.evidence !== 'evidence' || decision.debate.decision.openDoubt !== 'B may be right') return simWorldFailure('C1 decision, evidence, and open doubt must survive broken members', JSON.stringify({ calls, debate: decision.debate, endReason: decision.endReason }));

    const c2Calls: string[] = [], capPrompts: string[] = [];
    const capped = await runPattern(make(2), { now: () => 0, record() {}, async launch({ task }) {
      c2Calls.push(task.taskId); capPrompts.push(task.prompt);
      return { ok: true, output: JSON.stringify({ answer: c2Calls.length === 3 ? 'Chair closing' : 'position', newFacts: [`fact ${c2Calls.length}`] }) };
    } });
    const closingInstruction = 'As chair, give a short closing answer now.';
    const capClosed = capped.debate?.reason === 'max-turns' && capped.debate.closing === 'Chair closing' && JSON.stringify(capped.attempts.map(a => a.name)) === JSON.stringify(['a', 'b', 'a']) && JSON.stringify(c2Calls) === JSON.stringify(['debate-1', 'debate-2', 'debate-3']) && JSON.stringify(capPrompts.map(p => p.includes(closingInstruction))) === JSON.stringify([false, false, true]);

    const quietPrompts: string[] = [];
    const quiet = await runPattern(make(6), { now: () => 0, record() {}, async launch({ task }) {
      quietPrompts.push(task.prompt);
      return { ok: true, output: '{"answer":"position","newFacts":[]}' };
    } });
    const quietClosed = quiet.debate?.reason === 'nothing-new' && quiet.debate.closing === 'position' && JSON.stringify(quiet.attempts.map(a => a.name)) === JSON.stringify(['a', 'b', 'c', 'a']) && JSON.stringify(quietPrompts.map(p => p.includes(closingInstruction))) === JSON.stringify([false, false, false, true]);
    if (!capClosed || !quietClosed) return simWorldFailure('C2 both stop triggers must give the chair exactly one closing turn', JSON.stringify({ capClosed, quietClosed, capped: capped.debate, quiet: quiet.debate }));

    const undecided = await runPattern(make(2), { now: () => 0, record() {}, async launch({ task }) {
      const answer = task.taskId === 'debate-1' ? 'A last position' : task.taskId === 'debate-2' ? 'B last position' : 'A closing position';
      return { ok: true, output: JSON.stringify({ answer, newFacts: [] }) };
    } });
    if (undecided.endReason !== 'failed' || undecided.debate?.decision !== undefined || JSON.stringify(undecided.debate?.lastPositions) !== JSON.stringify([{ member: 'a', position: 'A closing position' }, { member: 'b', position: 'B last position' }, { member: 'c', position: 'No response' }])) return simWorldFailure('C3 undecided debates stay failed and display each side last position', JSON.stringify(undecided.debate));

    // A virtual clock measures the armed deadline exactly, independent of host scheduler delay.
    let clock = 0;
    const armed: number[] = [];
    const realTimeout = globalThis.setTimeout;
    let pendingNobody: ReturnType<typeof runPattern>;
    try {
      globalThis.setTimeout = ((callback: () => void, delay = 0) => {
        armed.push(delay);
        globalThis.setTimeout = realTimeout;
        return realTimeout(() => { clock += delay; callback(); }, 0);
      }) as typeof setTimeout;
      pendingNobody = runPattern(make(6, '20ms'), { now: () => clock, record() {}, launch: () => new Promise(() => {}) });
    } finally { globalThis.setTimeout = realTimeout; }
    const nobody = await pendingNobody;
    if (JSON.stringify(armed) !== '[20]' || clock !== 20 || nobody.endReason !== 'failed' || nobody.debate?.stopReason !== 'Nobody participated in the debate') return simWorldFailure('C4 nobody responds and the debate ends at its 20ms deadline', JSON.stringify({ armed, clock, debate: nobody.debate }));
    // Literal baseline from the original scene on main: its recorder event and its own broken-turn assertion.
    const originalEvents: unknown[] = [];
    const original = await simWorldScenarios[0]!.run({ ...ctx, recorder: { ...ctx.recorder, event(kind, data) { originalEvents.push({ kind, data }); } } });
    if (!original.ok || JSON.stringify(originalEvents) !== '[{"kind":"undecided","data":{"reason":"nothing-new","endReason":"failed"}}]') return simWorldFailure('E1 original main scene and its recorded outcome remain unchanged', JSON.stringify({ original, originalEvents }));
    if ([decision, capped, quiet, undecided, nobody].some(result => result.pattern !== 'group-chat')) return simWorldFailure('U1 every open piece must run through the shipped group-chat entry', JSON.stringify([decision.pattern, capped.pattern, quiet.pattern, undecided.pattern, nobody.pattern]));
    ctx.recorder.event('rest-open', { c1: decision.debate?.decision, c2: capped.debate, c3: undecided.debate, c4: nobody.debate });
    return { ok: true };
  },
}];
