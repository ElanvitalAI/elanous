import { dispatchSessionRuntimeTool } from '../../../session-runtime/index.js';
import { dispatchAutonomousTool } from '../../../agent/autonomous-tools.js';

export async function observeToolCallContext(): Promise<unknown> {
  let observed: unknown;
  await dispatchSessionRuntimeTool('SelfImplement', { feature: 'test task' }, {
    userText: 'test task',
    sessionId: 'session-example',
    toolCallId: 'call-example',
    getToolRuntime: () => undefined,
    dispatchToolRuntime: async () => { throw new Error('unexpected runtime'); },
    dispatchPluginTool: async () => { throw new Error('unexpected plugin'); },
    dispatchAutonomousTool: (name, args, ctx) => dispatchAutonomousTool(name, args, {
      ...ctx,
      selfImplementDispatch: async (_args, dispatchCtx) => {
        observed = { sessionId: dispatchCtx.sessionId, toolCallId: dispatchCtx.toolCallId };
        return { ok: true } as never;
      },
    }),
  });
  return observed;
}
