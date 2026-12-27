// SUBAGENT-NO-LIMITS: which tools a subagent body holds. Reading tools at every level, a shell that stays open where the body has its own
// checkout, and never the ones that start another body, need a person, spend money or publish (capsule-isolation.yaml tools).
// 세 얼굴: 관측 = `capsule.tools` / 판단 = the policy lists / 수복 = a refusal names the tool and why, and a body's shells end with it.
import { resolve } from 'node:path';
import policy from '../../graphs/policies/capsule-isolation.yaml';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import { debug } from '../debug/log.js';
import { dispatchPtyShellTool, buildPtyShellSpecs } from '../boot/daemon-tools/pty-shell.js';
import type { IsolationLevel } from './capsule-isolation.js';

export interface ToolSet {
  readonly specs: readonly LLMToolSpec[];
  dispatch(name: string, args: Record<string, unknown>, context?: { signal?: AbortSignal }): Promise<unknown>;
}
const never = new Set(policy.tools.never.flat()), reads = new Set(policy.tools.reads), shell = new Set(policy.tools.shell);
export const readsOnly = (name: string): boolean => reads.has(name);
const refused = (level: string, tool: string, why?: string) => ({ code: 'workspace-tool-refused', level, tool, ...(why ? { why } : {}) });

/** Shells are kept by the process, and one process holds several bodies: a body sees and ends only its own. */
const shells = new Map<string, Set<string>>();
export async function endBodyShells(cwd: string): Promise<void> {
  const mine = shells.get(cwd);
  shells.delete(cwd);
  for (const process_id of mine ?? []) await dispatchPtyShellTool('PtyShellKill', { process_id, signal: 'SIGKILL' }).catch(() => undefined);
  if (mine?.size) debug.log('capsule.tools', 'shells-ended', { cwd, shells: mine.size });
}
async function callShell(cwd: string, name: string, args: Record<string, unknown>, committerName?: string): Promise<unknown> {
  const mine = shells.get(cwd) ?? shells.set(cwd, new Set()).get(cwd)!;
  if (name === 'PtyShellStart') {
    if (args.sshHost !== undefined) return { error: 'sshHost is not available to a subagent' };
    const env = args.env && typeof args.env === 'object' && !Array.isArray(args.env) ? args.env as Record<string, unknown> : {};
    const started = await dispatchPtyShellTool(name, { ...args, ...(committerName ? { env: { ...env, GIT_COMMITTER_NAME: committerName } } : {}), detach: false, workdir: resolve(cwd, String(args.workdir ?? '.')) }) as { output: string };
    const id = /process_id=(\S+)/.exec(started.output)?.[1];
    if (id) mine.add(id);
    return started;
  }
  if (name === 'PtyShellList') {
    const { output } = await dispatchPtyShellTool(name, {}) as { output: string };
    return { output: output.split('\n').filter(line => mine.has(line.trim().split(/\s+/)[0]!)).join('\n') || 'no active processes' };
  }
  return mine.has(String(args.process_id)) ? dispatchPtyShellTool(name, args) : { error: `unknown process_id ${String(args.process_id)}` };
}

/** `all` = the command line's tools for this folder · `overlay` = the file tools of an L2a view. */
export function capsuleTools(level: IsolationLevel, cwd: string, all: ToolSet, overlay?: ToolSet, committerName?: string): ToolSet {
  const open = level === 'L2b' ? buildPtyShellSpecs().filter(s => shell.has(s.name)) : [];
  const own = overlay?.specs.filter(s => !never.has(s.name)) ?? [];
  const specs = [...own, ...all.specs.filter(s => !never.has(s.name) && (level === 'L2b' || (level === 'L2a' && !overlay && !shell.has(s.name)) || reads.has(s.name)) && !own.some(o => o.name === s.name)), ...open];
  debug.log('capsule.tools', 'given', { level, tools: specs.length });
  return {
    specs,
    async dispatch(name, args, context) {
      if (never.has(name)) return refused(level, name, 'a subagent body never holds this tool');
      if (own.some(o => o.name === name)) return overlay!.dispatch(name, args, context);
  if (level === 'L2b') return shell.has(name) ? callShell(cwd, name, args, committerName).catch((e: unknown) => ({ error: String(e) })) : all.dispatch(name, args, context);
      if (level === 'L2a' && !overlay && !shell.has(name)) return all.dispatch(name, args, context);
      return reads.has(name) ? all.dispatch(name, args, context) : refused(level, name);
    },
  };
}
