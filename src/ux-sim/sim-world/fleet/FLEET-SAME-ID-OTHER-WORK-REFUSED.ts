import { env, LOCAL, poolWorld } from '../worker/fleet-pool.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const check = (name: string, observed: unknown, expected: unknown): SimWorldScenarioOutcome | null =>
  JSON.stringify(observed) === JSON.stringify(expected) ? null : {
    ok: false, reason: `${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`,
    diff: `${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`,
  };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-SAME-ID-OTHER-WORK-REFUSED',
  title: 'A task id held by other work is refused',
  async run(ctx) {
    const w = poolWorld({ bodies: [{ ...LOCAL, universe: 'test' }], random: ctx.random });
    w.pool.merge(w.mkPool('session-2'));
    w.pool.merge(w.mkPool('session-3'));
    const original = env(923, { taskId: 'SC-923', prompt: 'first goal', universe: 'test' });
    const start = w.pool.launch(original, 'session-1');
    const conflict = w.pool.launch({ ...original, prompt: 'other goal' }, 'session-2');
    const joined = w.pool.launch(original, 'session-2');
    const retry = w.pool.launch(original, 'session-1');
    const running = w.pending.map(p => [p.env.taskId, p.env.prompt, p.env.universe]);
    const finished = await w.finish(() => true, p => `answer to ${p.env.prompt}`);
    const notes = w.notes.map(n => [n.origin, n.taskId, n.ok, n.summary, n.ref]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const snapshot = w.pool.snapshot();
    const checks = [
      check('first goal accepted', start.accepted, true),
      check('other goal under SC-923 refused', conflict, { accepted: false, taskId: 'SC-923', reason: 'task SC-923 is held by other work' }),
      check('same goal from session-2 joins', joined, { accepted: true, taskId: 'SC-923', placement: { kind: 'wait', reason: 'joined the running task of the same id' } }),
      check('session-1 retry refused', retry, { accepted: false, taskId: 'SC-923', reason: 'task SC-923 already launched' }),
      check('real pool runs first goal once in test universe', running, [['SC-923', 'first goal', 'test']]),
      check('one run finished', finished, 1),
      check('each accepted origin receives the first goal answer once', notes, [['session-1', 'SC-923', true, 'answer to first goal', 'store://SC-923/result'], ['session-2', 'SC-923', true, 'answer to first goal', 'store://SC-923/result']]),
      check('stored answer belongs to the first goal', w.store.get('SC-923/result'), 'answer to first goal'),
      check('one task delivered with no remaining work', [snapshot.launched, snapshot.delivered, snapshot.live, snapshot.queued], [1, 1, 0, 0]),
    ];
    return checks.find(c => c !== null) ?? { ok: true };
  },
}];
