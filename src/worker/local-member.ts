// LOCAL-MEMBER-HAS-TOOLS — one member of a union or a fan-out, worked by a subagent of this process. S: a document door starts members through dispatchAgent.
// C: three doors gave the member no tools, so it answered «I cannot read files here», and the run was called done (12-29: four patterns, nothing read).
// Q: how does no door forget it again? A: they all start a member here. Observe = `given` and `used` in the answer · judge = a member without tools or without a
// start is no result · recover = the pattern sees a failed attempt and goes its own way: another try, another member, or an end that is not «done».
import { debug } from '../debug/log.js';
import type { ChildResult, SubagentEnvelope } from './subagent-scale-out.js';

type Dispatch = (args: Record<string, unknown> & { readonly description: string; readonly prompt: string }, opts: Record<string, unknown>) => Promise<{ readonly output: string }>;
export interface MemberPorts { readonly dispatch: Dispatch; readonly tools: (rights: MemberRights) => { readonly specs: readonly { readonly name: string }[]; readonly dispatch: unknown } }
/** A member never has more rights than the one who called it. `ours` = headquarters' own door, or a graph that comes with Elanous and was called by no other
 *  (`ourRun` of the runner). Everything else, also «not known», reads and searches inside the working folder, without a shell and without writing. */
export type MemberRights = 'ours' | 'look';
export const rightsOf = (ourRun: boolean | undefined): MemberRights => ourRun === true ? 'ours' : 'look';
const LOOK = new Set(['Read', 'Grep', 'Glob', 'ListDir']);
/** Read, search and, for work of ours, edit and shell: no terminal, no schedule, no memory, no messages. Not the tool set of a turn: that one brings the grid into the desktop app. */
export async function memberTools(rights: MemberRights): Promise<ReturnType<MemberPorts['tools']>> {
  const [{ buildCodingCoreNativeSpecs }, sr, sh, { getSessionCwd }] = await Promise.all([import('../agent/coding-core-tools.js'), import('../session-runtime/index.js'), import('../skills/tools/index.js'), import('../session/working-dir.js')]);
  const specs = [...buildCodingCoreNativeSpecs(), ...(rights === 'ours' ? [sh.buildBashTool()] : [])].filter(s => rights === 'ours' || LOOK.has(s.name)), planner = sr.createSearchPlannerState({ maxAutoNarrowCandidates: 2 });
  const no = (n: string) => ({ ok: false as const, error: `${n} is not among the tools of this member` });
  return { specs, dispatch: async (name: string, args: Record<string, unknown>, signal?: AbortSignal) => name === 'Bash' && rights === 'ours' ? sh.dispatchBash(args, { cwd: getSessionCwd(), ...(signal ? { signal } : {}) })
    : sr.dispatchSessionRuntimeTool(name, args, { signal, userText: '', modelFamily: undefined, searchPlannerState: planner, turnIndex: undefined, ptyDashboardOn: false, getToolRuntime: () => undefined,
      dispatchPluginTool: async (n: string) => no(n), dispatchToolRuntime: async (n: string) => no(n), ...(rights === 'ours' ? {} : { pathPolicy: 'strict' as const }) }) };
}
async function livePorts(rights: MemberRights): Promise<MemberPorts> {
  const [{ dispatchAgent }, tools] = await Promise.all([import('../skills/tools/agent.js'), memberTools(rights)]);
  return { dispatch: dispatchAgent as unknown as Dispatch, tools: () => tools };
}
// Chat members use the daemon's cwd-anchored, sensitive-path-guarded readers.
async function scopedLookPorts(cwd: string): Promise<MemberPorts> {
  const [{ dispatchAgent }, read, grep] = await Promise.all([import('../skills/tools/agent.js'), import('../boot/daemon-tools/read.js'), import('../boot/daemon-tools/grep.js')]);
  return { dispatch: dispatchAgent as unknown as Dispatch, tools: () => ({
    specs: [read.buildReadTool(), grep.buildGrepTool()],
    dispatch: async (name: string, args: Record<string, unknown>, signal?: AbortSignal) => {
      const ctx = { cwd, signal: signal ?? new AbortController().signal };
      if (name === 'Read') return read.dispatchRead(args, ctx);
      if (name === 'Grep') return grep.dispatchGrep(args as unknown as Parameters<typeof grep.dispatchGrep>[0], ctx);
      return { error: `${name} is not among the tools of this member` };
    },
  }) };
}
/** A member starts no members of its own. */
const OWN = new Set(['work_together', 'Agent']);
export async function runLocalMember(task: Pick<SubagentEnvelope, 'description' | 'prompt'> & { readonly subagentType?: string }, rights: MemberRights, signal?: AbortSignal, ports?: MemberPorts, scope?: { cwd: string; parentSessionId?: string }): Promise<ChildResult> {
  const p = ports ?? (scope && rights === 'look' ? await scopedLookPorts(scope.cwd) : await livePorts(rights)), built = p.tools(rights), specs = built.specs.filter(s => !OWN.has(s.name) && (rights === 'ours' || LOOK.has(s.name)));
  if (signal?.aborted) return { ok: false, output: 'cancelled', given: 0, used: 0 };
  if (!specs.length) { debug.log('worker.local-member', 'no-tools', { task: task.description }, { level: 'warn' }); return { ok: false, output: 'not started: there were no tools for this member', given: 0, used: 0 }; }
  let used = 0; const names = new Set(specs.map(s => s.name)), run = built.dispatch as (name: string, ...rest: unknown[]) => Promise<unknown>;
  const out = await p.dispatch({ description: task.description, prompt: task.prompt, ...(task.subagentType ? { subagent_type: task.subagentType } : {}), run_in_background: false },
    { awaitResult: true, ...(scope ? { cwd: scope.cwd, parentSessionId: scope.parentSessionId } : {}), hostTools: specs, // A name that was not given is not run either, and a refusal of a tool is an answer to the member and not its end.
      dispatchTool: async (name: string, ...rest: unknown[]) => {
        if (!names.has(name)) { debug.log('worker.local-member', 'refused', { task: task.description, tool: name, rights }, { level: 'warn' }); return { error: `${name} is not among the tools of this member` }; }
        try { return await run(name, ...rest); } catch (error) { debug.log('worker.local-member', 'tool-failed', { task: task.description, tool: name, rights, error: String(error) }, { level: 'warn' }); return { error: error instanceof Error ? error.message : String(error) }; }
      }, onChildToolCall: () => { used++; }, ...(signal ? { signal } : {}) });
  return { ok: !out.output.startsWith('NOT SPAWNED'), output: out.output, given: specs.length, used };
}
