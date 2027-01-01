import { dispatchAgent, type DispatchAgentOpts } from './agent.js';
import { answeredMaker } from '../../kit/union-spec/another-maker.js';
import type { ChildResult } from '../../worker/subagent-scale-out.js';
import { answeredProvider } from '../../kit/elan-organ/union-relay.js';
import { looksLikeCreditRefusal } from '../../kit/compute-grant/class-ended.js';

/** A chat member has at most two dispatches. A stub or a broken body is not an answer. */
export async function runWorkTogetherMember(args: Parameters<typeof dispatchAgent>[0], opts: DispatchAgentOpts): Promise<ChildResult> {
  const losses: string[] = [];
  for (let attempt = 0; attempt < 2 && !opts.signal?.aborted; attempt++) {
    try {
      const result = await dispatchAgent(args, opts);
      const text = result.output ?? '';
      const why = result.taskId === 'dedup' ? 'repeated request stub'
        : text.trimStart().startsWith('NOT SPAWNED') ? `not started: ${text.trim()}`
        : !text.trim() ? 'empty text' : undefined;
      if (!why) {
        const answered = result.answeredBy?.at(-1);
        const maker = answeredMaker(answered);
        const provider = answered ? answeredProvider(answered)?.trim().toLowerCase() : null;
        return { ok: true, output: text, ...(maker ? { maker } : {}), ...(provider && provider !== 'unknown' && provider !== '?' ? { provider } : {}), ...(losses.length ? { why: `Recovered after ${losses.join('; ')}` } : {}) };
      }
      losses.push(why);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failure = `${String((error as { status?: unknown } | null)?.status ?? '')} ${message}`;
      if (looksLikeCreditRefusal(failure)) throw error;
      losses.push(/^NOT SPAWNED\b/i.test(message) ? `not started: ${message}` : `body ended in error: ${message}`);
    }
  }
  const why = losses.length ? losses.join('; ') : 'cancelled before start';
  return { ok: false, output: why, why };
}
