// A14/A15 — run the production provider against a synthetic ACP peer over stdio.
import { deepStrictEqual, notStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AcpBackendSpec } from '../../../acp/backend-registry.js';
import { ACP_LLM_BACKENDS, type AcpLlmBackendId } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy, type AcpPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { acpLlmCapabilities, acpLlmSteer, makeAcpLlmProvider, type AcpCallMetrics } from '../../../llm/acp-llm/provider.js';
import type { LLMMessage, LLMOpts, LLMStreamEvent } from '../../../llm/types.js';
import { signalUrgentSteer } from '../../../session/urgent-steer.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const fixture: AcpBackendSpec = {
  id: 'fake-acp-llm', label: 'Synthetic ACP peer', command: process.execPath,
  args: [resolve(import.meta.dir, '../../../../test/fixtures/fake-acp-llm-server.ts')],
  npmPackage: '', npmVersion: '', transport: 'acp',
};

interface SessionEcho {
  pid: number;
  session: string;
  last: string;
  how: string;
  turns: number;
  forkedFrom: string | null;
}

const user = (content: string): LLMMessage => ({ role: 'user', content });
const assistant = (content: string): LLMMessage => ({ role: 'assistant', content });
const echo = (text: string): SessionEcho => JSON.parse(text);

async function collect(stream: AsyncIterable<LLMStreamEvent>): Promise<string> {
  let text = '';
  for await (const event of stream) if (event.type === 'text') text += event.delta;
  return text;
}

async function withPeer(
  ctx: SimWorldScenarioContext,
  name: string,
  backend: AcpLlmBackendId,
  policy: Partial<AcpPoolPolicy>,
  run: (rig: {
    pool: AcpLlmPool;
    provider: ReturnType<typeof makeAcpLlmProvider>;
    state: string;
    metrics: AcpCallMetrics[];
  }) => Promise<void>,
) {
  const state = join(ctx.universeRoot, name);
  mkdirSync(state);
  const pool = new AcpLlmPool({ ...ACP_LLM_BACKENDS[backend], spec: async () => fixture }, {
    cwd: state,
    policy: { ...defaultPoolPolicy(16 * 1024 ** 3), startProbeMs: 3_000, sessionOpenMs: 3_000, ...policy },
    env: {
      FAKE_ACP_LLM_STATE: state,
      FAKE_ACP_LLM_FLAVOR: backend,
      FAKE_ACP_LLM_LOAD_ONLY: name === 'load' ? '1' : '0',
    },
    readRssMb: async () => null,
  });
  const metrics: AcpCallMetrics[] = [];
  const provider = makeAcpLlmProvider(backend, {
    pool,
    installed: () => true,
    onMetrics(turn) {
      metrics.push(turn);
      ctx.recorder.event('acp-session.turn', {
        peer: name, session: turn.session, prompts: turn.prompts, steered: turn.steered, stopReason: turn.stopReason,
      });
    },
  });
  try {
    await run({ pool, provider, state, metrics });
    deepStrictEqual(pool.stats().busy, 0);
  } finally {
    await pool.dispose();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ACP-LLM-PR2-SESSION',
  title: 'ACP session continuation, transcript recovery, steering, and goals',
  async run(ctx) {
    const first = user('MARK:echo first');
    const next = user('MARK:echo next');
    const follow = (answer: string) => [first, assistant(answer), next];
    try {
      await withPeer(ctx, 'resume', 'agy', { maxWorkers: 1, maxCallsPerWorker: 2 }, async ({ provider, state, metrics }) => {
        const chat = (messages: LLMMessage[]) => collect(provider.streamChat!(messages, {}));
        const answer = await chat([first]);
        const original = echo(answer);
        const reusedAnswer = await chat(follow(answer));
        const reused = echo(reusedAnswer);
        deepStrictEqual([reused.pid, reused.session, reused.last, reused.turns], [original.pid, original.session, next.content, 2]);

        const third = user('MARK:echo third');
        const resumeHistory = [...follow(answer), assistant(reusedAnswer), third];
        const resumedAnswer = await chat(resumeHistory);
        const resumed = echo(resumedAnswer);
        notStrictEqual(resumed.pid, original.pid);
        deepStrictEqual([resumed.session, resumed.how, resumed.last, resumed.turns], [original.session, 'resumed', third.content, 3]);

        const fourth = user('MARK:echo fourth');
        const history = [...resumeHistory, assistant(resumedAnswer), fourth];
        const fourthAnswer = await chat(history); // Exhaust the second worker's call budget.
        unlinkSync(join(state, `session-${original.session}.json`));
        ctx.recorder.event('acp-session.expire', { peer: 'resume' });
        const recovery = user('MARK:echo recovery');
        const recovered = echo(await chat([...history, assistant(fourthAnswer), recovery]));
        notStrictEqual(recovered.session, original.session);
        deepStrictEqual(recovered.turns, 1);
        ok(recovered.last.includes(String(first.content)) && recovered.last.endsWith(String(recovery.content)),
          'A fresh session must receive the earlier and current user turns after resume fails');
        deepStrictEqual(metrics.map((m) => m.session), ['fresh', 'same', 'resume', 'same', 'fresh']);
      });

      await withPeer(ctx, 'load', 'agy', { maxWorkers: 1, maxCallsPerWorker: 1 }, async ({ provider, metrics }) => {
        const answer = await collect(provider.streamChat!([first], {}));
        const loaded = echo(await collect(provider.streamChat!(follow(answer), {})));
        notStrictEqual(loaded.pid, echo(answer).pid);
        deepStrictEqual([loaded.session, loaded.how, loaded.last, loaded.turns], [echo(answer).session, 'loaded', next.content, 2]);
        deepStrictEqual(metrics.map((m) => m.session), ['fresh', 'load']);
      });

      await withPeer(ctx, 'fork', 'claude', { maxWorkers: 2 }, async ({ provider, pool, state, metrics }) => {
        const sessionId = `sim-session:${ctx.universeRoot}`;
        const chat = (messages: LLMMessage[], opts: LLMOpts = {}) => provider.streamChat!(messages, opts);
        const answer = await collect(chat([first]));
        const original = echo(answer);
        const busy = chat([user('MARK:echo unrelated turn')]);
        try {
          const firstEvent = await busy.next();
          deepStrictEqual(firstEvent.value?.type, 'text');
          const forked = echo(await collect(chat(follow(answer), { sessionId })));
          notStrictEqual(forked.pid, original.pid);
          notStrictEqual(forked.session, original.session);
          deepStrictEqual([forked.forkedFrom, forked.how, forked.last], [original.session, 'resumed', next.content]);
          deepStrictEqual(metrics.at(-1)?.session, 'fork');
        } finally {
          await collect(busy);
        }

        const goalStart = user('MARK:echo goal setup');
        const goalAnswer = await collect(chat([goalStart], { sessionId }));
        deepStrictEqual(await acpLlmSteer(sessionId, { goal: 'Keep the synthetic goal' }), 'goal-set');
        deepStrictEqual(await collect(chat([goalStart, assistant(goalAnswer), user('MARK:goal')], { sessionId })),
          'goal=Keep the synthetic goal');
        const capabilities = acpLlmCapabilities('claude', pool);
        deepStrictEqual([capabilities.steering, capabilities.goal], [true, true]);
        ok(capabilities.extensions.includes('promptQueueing'));

        const controller = new AbortController();
        const pending = collect(chat([user('MARK:steer')], {
          sessionId, signal: controller.signal, drainPendingUserInput: () => ['Include the synthetic steering input'],
        }));
        const ready = async () => {
          // The fixture persists the prompt as soon as it is delivered over ACP.
          for (let attempt = 0; attempt < 100; attempt++) {
            if (readdirSync(state).some((file) => file.startsWith('session-') &&
              readFileSync(join(state, file), 'utf8').includes('MARK:steer'))) return;
            await Bun.sleep(20);
          }
          throw new Error('Synthetic peer did not receive the steering prompt');
        };
        try {
          const [text] = await Promise.all([
            pending,
            ready().then(() => {
              ctx.recorder.event('acp-session.urgent-input', { peer: 'fork' });
              signalUrgentSteer(sessionId);
            }),
          ]);
          ok(text.startsWith('steered: ') && text.includes('Include the synthetic steering input'));
          deepStrictEqual([metrics.at(-1)?.steered, metrics.at(-1)?.prompts], [1, 1]);
        } finally {
          controller.abort();
          await pending.catch(() => {});
        }
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
