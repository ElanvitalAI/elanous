import { nestCapReached } from '../../agent/nest-depth.js';
import { dispatchWorkTogether, workTogetherSpec } from '../../skills/tools/work-together.js';
import { runLocalMember } from '../../worker/local-member.js';
import type { DaemonToolDispatchCtx } from './types.js';

export { workTogetherSpec };
export async function dispatchChatWorkTogether(args: Record<string, unknown>, ctx: DaemonToolDispatchCtx) {
  if (nestCapReached() || ctx.requestOrigin === 'external-agent' || ctx.appDeploymentSession === 'member' || ctx.appDeploymentSession === 'anonymous')
    return { ok: false, error: 'work_together is unavailable in this session' };
  return dispatchWorkTogether(args, { surface: 'chat', signal: ctx.signal, parentSessionId: ctx.sessionId, agentCwd: ctx.cwd },
    { launch: ({ task }, signal) => runLocalMember(task, 'look', signal, undefined, { cwd: ctx.cwd, parentSessionId: ctx.sessionId }) });
}
