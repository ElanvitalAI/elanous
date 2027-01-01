// ONE-RUN-WAITS-HERE — on 2026-12-30 implementing bodies started a helper, declared «waiting» and ended: no next turn ever came, and the fleet
// read «no diff». The real goal loop, registry and notification queue run here; only the model's turns are written down.
import { join } from 'node:path';
import { oneRunHelpers } from '../../../agent/one-run-helpers.js';
import { AgentRegistry } from '../../../agent/registry.js';
import { TaskNotificationQueue, wireTaskNotifications } from '../../../agent/task-notification.js';
import { GOAL_NO_NEXT_TURN_PROMPT, runGoalLoop } from '../../../core-turn/run-goal-loop.js';
import type { SimWorldScenario } from '../types.js';

const FOUND = 'the lane drops its second row in src/kit/lane.ts';
type Said = { readonly status: 'waiting' | 'blocked' | 'complete'; readonly evidence: string; readonly startsHelper?: true };

/** One implementing run: `said` = what the model declares at the end of each round · the result = how the run closed and what each round had read. */
export async function oneRun(root: string, said: readonly Said[], more: { readonly helperFails?: true; readonly nextTurn?: true } = {}) {
  const session = 'implementing-body', registry = new AgentRegistry(), queue = new TaskNotificationQueue(join(root, 'agent-results'));
  const unwire = wireTaskNotifications(queue, registry), read: string[] = [];
  let contract = '';
  let release: () => void = () => {};
  try {
    const result = await runGoalLoop({ sessionId: session, messages: [{ role: 'user', content: 'Mend the lane.' }], tools: [], dispatchTool: async () => null, signal: new AbortController().signal }, {
      controlSpaceId: null, intentStallProvider: null, changedFiles: () => [], attachLifecycleBridge: () => () => {}, startLivenessHeartbeat: () => () => {},
      ...(more.nextTurn ? {} : oneRunHelpers(session, registry, queue)),
      runTurn: async ctx => {
        const turn = said[read.length];
        if (!turn) throw new Error('The run went on after its last round.');
        read.push(ctx.messages.filter(m => m.role === 'user').map(m => String(m.content)).join('\n'));
        contract = ctx.messages.filter(m => m.role === 'system').map(m => String(m.content)).join('\n') + JSON.stringify(ctx.tools);
        if (turn.startsHelper) {
          const task = registry.register({ name: 'general-purpose', systemPrompt: '' } as never, 'Look for the cause.');
          Object.assign(task, { background: true, parentSessionId: session });
          const finished = new Promise<void>(done => { release = done; });
          void registry.runManaged(task.id, async () => { await finished; if (more.helperFails) throw new Error('the helper lost its brain'); return FOUND; }).catch(() => {});
          // The helper ends after this turn has closed, as in a real run.
          setImmediate(release);
        }
        ctx.callbacks?.onTurnComplete?.([{ role: 'assistant', content: [{ type: 'tool_use', name: 'update_goal', id: `g${read.length}`,
          input: { status: turn.status, evidence: turn.evidence, attempts: 2, nextCheck: 'when the helper is done' } }] }]);
        return { stopReason: 'end_turn', finalText: `Round ${read.length}.` };
      },
    });
    return { stop: result.stopReason, complete: result.goalComplete, rounds: read.length, last: read.at(-1)!, text: result.finalText, contract };
  } finally { release(); unwire(); }
}

const WAITS: Said = { status: 'waiting', evidence: 'A helper is looking for the cause.', startsHelper: true }, DONE: Said = { status: 'complete', evidence: 'src/kit/lane.ts is mended and its test passes.' };
const BLOCKED: Said = { status: 'blocked', evidence: 'The cause is in src/kit/other.ts, which this goal may not change.' };
const KEY = `sk-${'a1B2'.repeat(12)}`, LEAK: Said = { status: 'blocked', evidence: `The call with ${KEY} was refused.` };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-RUN-WAITS-HERE', title: 'A body that runs once waits for its helper, reads its result and goes on',
  async run(ctx) {
    const root = (name: string) => join(ctx.universeRoot, name);
    const got = {
      helper: await oneRun(root('helper'), [WAITS, DONE]),
      failed: await oneRun(root('failed'), [WAITS, DONE], { helperFails: true }),
      nobody: await oneRun(root('nobody'), [{ status: 'waiting', evidence: 'Someone will answer.' }, DONE]),
      blocked: await oneRun(root('blocked'), [BLOCKED, BLOCKED, BLOCKED]),
      leak: await oneRun(root('leak'), [LEAK, LEAK, LEAK]),
      seat: await oneRun(root('seat'), [WAITS], { nextTurn: true }),
    };
    const wrong = [
      ...(got.helper.complete && got.helper.rounds === 2 && got.helper.last.includes(FOUND) ? [] : ['the result of the helper did not reach the next round']),
      ...(got.failed.complete && got.failed.last.includes('the helper lost its brain') ? [] : ['a failed helper was not told']),
      ...(got.nobody.complete && got.nobody.last.includes(GOAL_NO_NEXT_TURN_PROMPT) ? [] : ['a run that waits for nobody was not told so']),
      ...(got.blocked.stop === 'no_progress' && got.blocked.text.includes(`BLOCKED: ${BLOCKED.evidence}`) ? [] : ['the answer does not say what blocked it']),
      ...(got.seat.stop === 'waiting' && got.seat.rounds === 1 ? [] : ['a seat with a next turn no longer closes on waiting']),
    ];
    // A round is the whole contract the model sees, without the advice of a seat: no next turn, no work handed to the background.
    const told = got.blocked.last + got.blocked.contract, seatTold = got.seat.contract;
    if (/다음 턴을 (?:연다|엶)|\[delegate\]/u.test(told) || !told.includes('다음 턴이 없다')) wrong.push('the run is still told that a next turn comes');
    if (!/다음 턴을 연다/u.test(seatTold)) wrong.push('a seat lost its own rule');
    if (got.leak.text.includes(KEY) || !got.leak.text.includes('BLOCKED: The call with')) wrong.push('the reason of a blocked run is not masked');
    ctx.recorder.event('one-run', { ...got, leak: { ...got.leak, text: got.leak.text.replaceAll(KEY, '<key>'), last: '' } });
    return wrong.length ? { ok: false, reason: wrong.join(' · '), diff: JSON.stringify(got) } : { ok: true };
  },
}];
