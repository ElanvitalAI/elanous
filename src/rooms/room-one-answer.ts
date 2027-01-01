import { oneAnswer } from '../kit/union-spec/one-answer.js';
import type { UnionSpec } from '../kit/union-spec/types.js';
import type { RoomLedger, RoomMessage } from './room-ledger.js';

/** A short, tool-free subscription turn. The port also permits a simulated outside world. `byOwner`: the owner of this computer asked, not another member. */
export type RoomSynthesis = (prompt: string, signal: AbortSignal, byOwner?: boolean) => Promise<string>;

export const liveRoomSynthesis: RoomSynthesis = async (prompt, signal, byOwner) => {
  const [{ decideProviderForConfig, streamLLM }, { getUserConfig }] = await Promise.all([import('../llm.js'), import('../user-config.js')]);
  // With a login the login answers. The owner who has only a key for his AI hears the answer from that; nobody else spends it.
  const ownKey = byOwner && decideProviderForConfig(getUserConfig()).auth === 'apikey';
  return streamLLM([{ role: 'user', content: prompt }], () => {}, { signal, subscriptionOnly: true, ...(ownKey ? { ownKey } : {}) });
};

/** Failure is deliberately invisible: the previous room answer remains open. */
export async function roomOneAnswer(ledger: RoomLedger, trigger: RoomMessage, answers: readonly RoomMessage[], label: (address: string) => string, synthesize: RoomSynthesis, signal: AbortSignal, timeoutMs: number): Promise<void> {
  if (signal.aborted || trigger.fromKind !== 'human' || trigger.thread || answers.length < 2) return;
  const spec: UnionSpec = { apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'room-answer' }, spec: {
    goal: trigger.body, bodies: { room: { needs: { verbs: ['answer'] } } }, topology: { pattern: 'pipeline', stages: [] },
    budgets: { wall: `${Math.max(1, timeoutMs)}ms`, gbHours: 0, members: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 },
  } };
  let succeeded = false;
  const missing = (trigger.to ?? []).filter(a => a.startsWith('bot:') && !answers.some(answer => answer.from === a));
  const result = await oneAnswer(spec, { pattern: 'pipeline', attempts: [], endReason: 'done' }, answers.map(a => ({ member: label(a.from), text: a.body })), {
    now: Date.now, record() {}, signal,
    async launch(request, childSignal) {
      const output = await synthesize(request.task.prompt + `\nSay where the members differ, and what remains open. Answer in the language of the question. These named bots did not answer: ${JSON.stringify(missing.map(label))}. Do not invent their views.`, childSignal ?? signal, trigger.from === 'human:owner');
      succeeded = !childSignal?.aborted && !!output.trim();
      return { ok: succeeded, output };
    },
  });
  if (!signal.aborted && succeeded && result?.answer.trim()) ledger.combinedAnswer(trigger.room, result.answer, trigger.id, answers.map(a => a.id));
}
