// BODY-KEEPS-ITS-LAST-STEPS (12-26 03:14 to 03:32): a body read files for 191 turns. Each time its conversation was full, everything but its task and the
// notes it had not written went to the archive, so it began again 13 times and changed nothing. The real context of a subagent runs here, turn by turn.
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createSubagentContext, subagentContextState } from '../../../agent/context.js';
import { archivePath } from '../../../compact/archive.js';
import { resolveAutoCompactWindow } from '../../../compact/auto.js';
import type { LLMMessage } from '../../../llm/types.js';
import { estimateMessagesTokens } from '../../../tokens.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MODEL = 'fake-model';
const blocks = (messages: readonly LLMMessage[], type: string, key: string): unknown[] =>
  messages.flatMap(m => (Array.isArray(m.content) ? m.content : []) as unknown as Record<string, unknown>[]).filter(b => b.type === type).map(b => b[key]);

/** `steps` turns of a body that writes no notes; each reads `words` words. After each turn its context may be cut. */
async function body(steps: number, words: number) {
  const id = randomUUID(), window = resolveAutoCompactWindow(MODEL);
  let history: LLMMessage[] = [{ role: 'user', content: 'Repair the counter.' }];
  const context = createSubagentContext(id, history), after: { at: number; last: unknown; whole: boolean; room: boolean; task: boolean }[] = [];
  try {
    for (let n = 0; n < steps; n++) {
      history.push({ role: 'assistant', content: [{ type: 'tool_use', id: `step-${n}`, name: 'Read', input: { path: `src/${n}.ts` } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: `step-${n}`, content: 'word '.repeat(words) }] });
      const cut = await context.strategy.compact(history, { model: MODEL, config: {} });
      if (!cut.reduced) continue;
      history = [...cut.messages];
      const calls = blocks(history, 'tool_use', 'id');
      after.push({ at: n, last: calls.at(-1), whole: calls.join() === blocks(history, 'tool_result', 'tool_use_id').join(), room: estimateMessagesTokens(history) < window * 0.5, task: history[0]!.content === 'Repair the counter.' });
    }
    return { after, cuts: subagentContextState(history)?.compactions ?? 0 };
  } finally { rmSync(archivePath(id), { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-KEEPS-ITS-LAST-STEPS',
  title: 'A body whose conversation is cut goes on from its last steps, each with its answer, also when it saved no notes',
  async run(ctx) {
    const plain = await body(60, 1_500), huge = await body(3, 40_000);
    ctx.recorder.event('last-steps', { plain, huge });
    if (!plain.after.length || plain.cuts !== plain.after.length) return simWorldFailure(`the conversation was cut ${plain.after.length} times and counted ${plain.cuts}`);
    const lost = plain.after.find(x => x.last !== `step-${x.at}`);
    if (lost) return simWorldFailure(`after the cut at step ${lost.at} the last step it knows is ${String(lost.last)}`);
    if ([...plain.after, ...huge.after].some(x => !x.whole)) return simWorldFailure('a result stayed without its call');
    if ([...plain.after, ...huge.after].some(x => !x.room || !x.task)) return simWorldFailure('the cut left no room, or the task went');
    if (huge.after.length !== 3 || huge.after.some(x => x.last !== undefined)) return simWorldFailure('a step larger than its share did not go to the archive');
    return { ok: true };
  },
}];
