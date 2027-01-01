import { strict as assert } from 'node:assert';
import { spyOn } from 'bun:test';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { runDaemonPromptTurn } from '../../../boot/daemon-prompt-turn.js';
import * as core from '../../../core-turn/run-core-turn.js';
import type { SimWorldScenario } from '../scenario.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-6192088189CCDFF100BC-REST-REMAINING',
  title: 'A pre-aborted prompt leaves history and the core untouched',
  async run(ctx) {
    const history = new DaemonSessionHistory();
    const coreSpy = spyOn(core, 'runCoreTurn').mockImplementation(async () => ({
      finalText: 'normal answer', stopReason: 'end_turn', messages: [],
    }));
    const controller = new AbortController();
    controller.abort();
    const request = (sessionId: string) => ({
      nobodyToAsk: false as const,
      history,
      request: { sessionId, userText: 'hello', userContent: null, source: { kind: 'terminal' as const, provider: 'tui' as const }, effectiveSystemPrompt: '', tools: null },
      dispatchToolErrorMessage: 'tool error',
    });
    const rejected = async (sessionId: string) => {
      await assert.rejects(runDaemonPromptTurn({ ...request(sessionId), signal: controller.signal }), { name: 'AbortError' });
      assert.deepEqual(history.get(sessionId), []);
    };
    try {
      await rejected('cancelled');
      await rejected('cancelled');
      await Promise.all([rejected('parallel-a'), rejected('parallel-b')]);
      assert.equal(coreSpy.mock.calls.length, 0);
      const result = await runDaemonPromptTurn(request('normal'));
      assert.equal(result.text, 'normal answer');
      assert.equal(result.stopReason, 'end_turn');
      assert.equal(coreSpy.mock.calls.length, 1);
      assert.equal(history.get('normal').length, 1);
      ctx.recorder.event('pre-aborted-prompt', { rejected: 4, coreCallsBeforeNormal: 0, normalCoreCalls: 1 });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally {
      coreSpy.mockRestore();
    }
  },
}];
