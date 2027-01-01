// TERMINAL-TEAM — the door that starts a helper: a subagent of this chat, as `work_together` starts its members. No second launcher.
// Its tools are the reading ones of the chat it works for, run by the chat's own surface: never more than its parent may do.
import type { DaemonToolSurface } from '../boot/daemon-tools/types.js';
import { runWorkTogetherMember } from '../skills/tools/work-together-member.js';
import type { HelperStart } from './helper.js';

const READS = new Set(['Read', 'Grep', 'Glob', 'ListDir']);
type Ctx = Parameters<DaemonToolSurface['dispatch']>[2];

export function helpersOf(surface: DaemonToolSurface, ctx: Ctx, sessionId: string, run: typeof runWorkTogetherMember = runWorkTogetherMember): HelperStart {
  const tools = surface.specs.filter((one) => READS.has(one.name));
  return async (task, signal, seen) => {
    if (!tools.length) return { ok: false, output: '', why: 'this chat has no tools to read with' };
    const done = await run({ description: task.name, prompt: task.prompt, run_in_background: false }, {
      awaitResult: true, signal, cwd: ctx.cwd, parentSessionId: sessionId, hostTools: tools,
      dispatchTool: async (name, args) => (READS.has(name) ? surface.dispatch(name, args, { ...ctx, signal }) : { error: `${name} is not among the tools of a helper` }),
      lifecycle: { waiting() {}, started: seen.started }, onChildText: seen.said,
    });
    return { ok: done.ok, output: done.ok ? done.output : '', ...(done.why ? { why: done.why } : {}) };
  };
}
