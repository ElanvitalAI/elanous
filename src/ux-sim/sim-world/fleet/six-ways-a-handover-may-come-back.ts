import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const document = `apiVersion: elanous/v1
kind: Union
metadata: { name: complaint }
spec:
  goal: resolve complaint
  bodies: { desk: { needs: { verbs: [make] } }, engineer: { needs: { verbs: [verify] } } }
  topology:
    pattern: handoff
    agents: [{ name: desk, body: desk, scope: customer }, { name: engineer, body: engineer, scope: technical }]
    first: desk
    maxHandoffs: 4
  budgets: { wall: 1m, gbHours: 1, members: 2, pace: { maxShare: 1 } }
  failure: { retry: 0, ladderUp: 0 }`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-HANDOVER-MAY-COME-BACK', title: 'Work can return when something new is found',
  async run(ctx) {
    async function execute(answers: object[], saved: any = null) {
      const prompts: any[] = [], targets: string[] = [], writes: any[] = []; let i = 0;
      const result = await runUnionDocument(document, {
        now: () => 0, record() {},
        handoffState: { async read() { return saved; }, async write(state) { saved = structuredClone(state); writes.push(structuredClone(state)); } },
        async launch(request) { targets.push(request.needs.verbs.join(',')); prompts.push(JSON.parse(request.task.prompt)); return { ok: true, output: JSON.stringify(answers[i++] ?? {}) }; },
      });
      return { detail: result.record.detail, prompts, targets, writes, saved };
    }
    const back = await execute([
      { done: 'desk work', open: 'diagnose', to: 'engineer', refusal: '' },
      { done: 'desk work; diagnosis', open: 'tell customer: new fact', to: 'desk', refusal: '' },
      { done: 'desk work; diagnosis; told customer', open: '', result: 'desk work; diagnosis; told customer' },
    ]);
    if (back.detail?.status !== 'done' || back.detail.result !== 'desk work; diagnosis; told customer' || back.prompts[2]?.done !== 'desk work; diagnosis') return simWorldFailure(`expected finished work with diagnosis; observed ${JSON.stringify(back)}`);
    const partial = await execute([
      { done: 'customer history recorded', open: 'diagnose', to: 'engineer', refusal: '' },
      { done: 'fault is a loose wire', open: 'tell customer the new fact', to: 'desk', refusal: '' },
      { done: 'customer notified', open: '', result: 'customer notified' },
    ]);
    if (partial.detail?.status !== 'done' || partial.detail.result !== 'customer history recorded\nfault is a loose wire\ncustomer notified' || partial.prompts[2]?.done !== 'customer history recorded\nfault is a loose wire') return simWorldFailure(`expected each agent's contribution preserved on return and in the result; observed ${JSON.stringify(partial)}`);
    const circle = await execute([
      { done: 'desk work', open: 'same part', to: 'engineer', refusal: '' },
      { done: 'desk work; engineer work', open: 'same part', to: 'desk', refusal: '' },
      { done: 'desk work; engineer work; more desk', open: 'same part', to: 'engineer', refusal: '' },
    ]);
    if (circle.detail?.status !== 'circle' || circle.detail.result !== 'desk work; engineer work; more desk' || circle.prompts.length !== 3) return simWorldFailure(`expected circle after one round with all work; observed ${JSON.stringify(circle)}`);
    const old = await execute([
      { done: 'old work; diagnosis', open: 'notify customer', to: 'desk', refusal: '' },
      { done: 'old work; diagnosis', open: '', result: 'old work; diagnosis' },
    ], { goal: 'resolve complaint', active: 'engineer', done: 'old work', open: 'diagnose', moves: 1, refusals: [] });
    if (old.detail?.result !== 'old work; diagnosis' || old.prompts[0]?.done !== 'old work') return simWorldFailure(`expected old save to resume with old work; observed ${JSON.stringify(old)}`);
    const refused = await execute([
      { done: '', open: 'diagnose', to: 'engineer', refusal: 'not technical' },
      { done: 'found loose wire', open: 'notify customer', to: 'desk', refusal: 'customer matter' },
      { done: 'notified', open: '', result: 'notified' },
    ]);
    if (refused.detail?.status !== 'done' || refused.targets.join(',') !== 'make,verify,make' || JSON.stringify(refused.detail.refusals) !== JSON.stringify([{ agent: 'desk', reason: 'not technical' }]) || refused.detail.result !== 'found loose wire\nnotified') return simWorldFailure(`expected a genuine refusal recorded without blocking a new part, and work preserved; observed ${JSON.stringify(refused)}`);
    const resumedCircle = await execute([
      { done: 'engineer work', open: 'same part', to: 'desk', refusal: '' },
      { done: 'more desk', open: 'same part', to: 'engineer', refusal: '' },
    ], circle.writes[0]);
    if (resumedCircle.detail?.status !== 'circle' || resumedCircle.targets.join(',') !== 'verify,make' || resumedCircle.detail.result !== 'desk work\nengineer work\nmore desk') return simWorldFailure(`expected saved move to detect the repeated destination and preserve work; observed ${JSON.stringify(resumedCircle)}`);
    const limited = await execute([
      { done: 'one', open: 'part 1', to: 'engineer', refusal: '' },
      { done: 'two', open: 'part 2', to: 'desk', refusal: '' },
      { done: 'three', open: 'part 3', to: 'engineer', refusal: '' },
      { done: 'four', open: 'part 4', to: 'desk', refusal: '' },
      { done: 'five', open: 'part 5', to: 'engineer', refusal: '' },
    ]);
    if (limited.detail?.status !== 'nobody fits' || limited.targets.length !== 5 || limited.detail.result !== 'one\ntwo\nthree\nfour\nfive') return simWorldFailure(`expected four handoffs at most and all five contributions retained; observed ${JSON.stringify(limited)}`);
    // The bodies have different verbs, so these are actual launch destinations, not just names in a prompt.
    if (back.targets.join(',') !== 'make,verify,make' || back.prompts[1]?.open !== 'diagnose' || back.prompts[2]?.open !== 'tell customer: new fact' || back.detail?.status !== 'done' || back.detail.result !== 'desk work; diagnosis; told customer') return simWorldFailure(`C1 expected desk, engineer, desk with new fact and finished work; observed ${JSON.stringify(back)}`);
    if (circle.targets.join(',') !== 'make,verify,make' || circle.prompts[1]?.open !== 'same part' || circle.prompts[2]?.open !== 'same part' || circle.detail?.status !== 'circle' || circle.detail.result !== 'desk work; engineer work; more desk') return simWorldFailure(`C2 expected one alternating round for the same part with all work; observed ${JSON.stringify(circle)}`);
    if (old.targets.join(',') !== 'verify,make' || old.prompts[0]?.open !== 'diagnose' || old.prompts[0]?.done !== 'old work' || old.writes[0]?.moves !== 2 || old.writes[0]?.active !== 'desk' || old.writes[0]?.open !== 'notify customer' || old.detail?.result !== 'old work; diagnosis') return simWorldFailure(`E1 expected saved engineer and task, then move count 2 and completion; observed ${JSON.stringify(old)}`);
    if (back.targets.join(',') !== 'make,verify,make' || back.prompts[2]?.open !== 'tell customer: new fact' || back.detail?.status !== 'done' || circle.targets.join(',') !== 'make,verify,make' || circle.prompts[1]?.open !== 'same part' || circle.prompts[2]?.open !== 'same part' || circle.detail?.status !== 'circle') return simWorldFailure(`U1 expected complaint returned with a new fact and a second complaint stopped after alternating; observed ${JSON.stringify({ back, circle })}`);
    ctx.recorder.event('handover.round-trip', { completed: true });
    return { ok: true };
  },
}];
