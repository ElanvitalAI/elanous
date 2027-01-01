import { spyOn, mock } from 'bun:test';
import type { SimWorldScenario } from '../types.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { abortActiveChatTurns } from '../../../nexus/api/chat-turn-lifecycle.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { createChatTabSpec } from '../../../nexus/kinds/chat.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import * as coreTurnModule from '../../../core-turn/run-core-turn.js';
import * as userConfigModule from '../../../user-config.js';

let portCursor = 49100;

function uniquePort(): number {
  portCursor += 1;
  return portCursor;
}

function fixture(): {
  state: ReturnType<typeof createNexusState>;
  registry: TabRegistry;
  bus: NexusEventBus;
} {
  const bus = new NexusEventBus();
  const state = createNexusState({ nexusVersion: '0.4.0', phase: 'B-3' });
  state.bus = bus;
  const registry = new TabRegistry(state);
  registry.register(createChatTabSpec({ id: 'chat:1' }));
  return { state, registry, bus };
}

function failure(check: string, expected: unknown, observed: unknown): { ok: false; diff: string } {
  return {
    ok: false,
    diff: `${check}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-3213A967D40432BF9C1B-18465-REST-OPEN',
  title: 'The shipped prompt stream detaches on reader cancel and stops on explicit cancellation',
  async run(ctx) {
    // Keep the scene attached to the production route and lifecycle seam. These reads
    // also make the product boundary explicit in the scene receipt.
    ctx.readProduct('src/nexus/api/http-server.ts');
    ctx.readProduct('src/nexus/api/meta-api.ts');
    ctx.readProduct('src/nexus/api/chat-turn-lifecycle.ts');

    const previousNexusDir = process.env.ELANOUS_NEXUS_DIR;
    process.env.ELANOUS_NEXUS_DIR = ctx.universeRoot;
    const sessionId = `sim-cancel-${ctx.seed}-${ctx.engine}`;
    let entered!: (signal: AbortSignal) => void;
    const turnEntered = new Promise<AbortSignal>((resolve) => { entered = resolve; });
    let finished!: (stopReason: string) => void;
    const turnFinished = new Promise<string>((resolve) => { finished = resolve; });
    const fix = fixture();
    const srv = startNexusHttpServer({
      ...fix,
      eventBus: fix.bus,
      startPort: uniquePort(),
      metaApi: {
        noAuth: true,
        history: new DaemonSessionHistory(),
      },
    });

    spyOn(userConfigModule, 'getUserConfig').mockReturnValue({ finance: { enabled: false } } as userConfigModule.UserConfig);
    spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(async (turn) => {
      entered(turn.signal);
      const stopReason = await new Promise<'aborted' | 'end_turn'>((resolve) => {
        if (turn.signal.aborted) {
          resolve('aborted');
          return;
        }
        turn.signal.addEventListener('abort', () => resolve('aborted'), { once: true });
        // A broken registration must fail with an observed value, not leave the scene hanging.
        setTimeout(() => resolve('end_turn'), 1_000);
      });
      finished(stopReason);
      return { stopReason, finalText: '' };
    });

    let response: Response | undefined;
    let signal: AbortSignal | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      // This is the shipped POST /v1/prompt/stream entry, not bun test or a handler
      // imported around the router.
      response = await fetch(`${srv.url}/v1/prompt/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, userText: 'simulated prompt' }),
      });
      signal = await Promise.race([
        turnEntered,
        new Promise<AbortSignal>((_, reject) => setTimeout(() => reject(new Error('daemon turn did not enter')), 2_000)),
      ]);
      reader = response.body?.getReader();
      if (!reader) return failure('POST /v1/prompt/stream response body', 'ReadableStream', null);

      // The current shipped contract deliberately treats a passive stream disconnect
      // as a detach. Stop is a separate, explicit daemon cancellation action.
      await reader.cancel();
      const detached = signal.aborted;
      abortActiveChatTurns(sessionId);
      const stopReason = await Promise.race([
        turnFinished,
        new Promise<string>((_, reject) => setTimeout(() => reject(new Error('daemon turn did not finish')), 2_000)),
      ]);
      const checks = {
        status: response.status,
        contentType: response.headers.get('content-type')?.includes('text/event-stream') ?? false,
        passiveDisconnectAborted: detached,
        explicitCancellationAborted: signal.aborted,
        stopReason,
      };
      ctx.recorder.event('sse.disconnect.proof', checks);
      if (checks.status !== 200) return failure('shipped POST status', 200, checks.status);
      if (!checks.contentType) return failure('shipped POST content type', 'text/event-stream', response.headers.get('content-type'));
      if (checks.passiveDisconnectAborted) return failure('ReadableStream cancel is passive', false, checks.passiveDisconnectAborted);
      if (!checks.explicitCancellationAborted) return failure('explicit daemon cancellation abort signal', true, checks.explicitCancellationAborted);
      if (checks.stopReason !== 'aborted') return failure('daemon stop reason', 'aborted', checks.stopReason);
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const observed = { status: response?.status ?? null, signalAborted: signal?.aborted ?? null, error: message };
      ctx.recorder.event('sse.disconnect.proof', observed);
      return failure('shipped prompt-stream cancellation', 'stream cancel detaches and explicit cancellation aborts', observed);
    } finally {
      if (signal && !signal.aborted) abortActiveChatTurns(sessionId);
      try { await reader?.cancel(); } catch { /* already cancelled */ }
      srv.stop();
      mock.restore();
      if (previousNexusDir === undefined) delete process.env.ELANOUS_NEXUS_DIR;
      else process.env.ELANOUS_NEXUS_DIR = previousNexusDir;
    }
  },
}];
