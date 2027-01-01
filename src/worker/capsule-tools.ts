// SUBAGENT-NO-LIMITS: which tools a subagent body holds: the ones that capsule-isolation.yaml names, and no other. Reading tools at every level, file tools
// and a shell that stays open where the body has its own checkout. A new tool of the product is not a helper's until somebody writes it there.
// 세 얼굴: 관측 = `capsule.tools` / 판단 = the policy lists / 수복 = a refusal names the tool and why, and a body's shells end with it.
import { resolve } from 'node:path';
import { contractFromDocument } from '../kit/goal-contract/index.js';
import policy from '../../graphs/policies/capsule-isolation.yaml';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import { debug } from '../debug/log.js';
import { dispatchPtyShellTool, buildPtyShellSpecs } from '../boot/daemon-tools/pty-shell.js';
import { loginPlaceReject } from '../kit/capsule-login/index.js';
import { resolveSpawnShape } from '../pty-shell/registry.js';
import { applySandbox } from '../shell-primitive/sandbox.js';
import type { IsolationLevel } from './capsule-isolation.js';
import type { CapsuleShellConfinement } from './capsule-shell-guard.js';

export interface ToolSet {
  readonly specs: readonly LLMToolSpec[];
  dispatch(name: string, args: Record<string, unknown>, context?: { signal?: AbortSignal }): Promise<unknown>;
}
const reads = new Set(policy.tools.reads), shell = new Set(policy.tools.shell), only = new Map<string, readonly string[]>(Object.entries(policy.tools.only));
const allowed = new Set([...policy.tools.files, ...reads, ...shell, ...only.keys()]);
const mayBeNamed = new Set(policy.tools.when_named);
const INSTEAD = 'Work in your checkout with the file tools and Bash, and commit: the fleet pushes, opens the pull request and starts any other work.';
/** The extra tools that the goal file itself asks for, out of the short list in the policy. The helper cannot add to its own goal. */
export function toolsNamedBy(goal: string): string[] {
  const read = contractFromDocument(goal);
  return 'value' in read ? (read.value.tools ?? []).filter(name => mayBeNamed.has(name)) : [];
}
export const readsOnly = (name: string): boolean => reads.has(name);
const refused = (level: string, tool: string, why?: string) => ({ code: 'workspace-tool-refused', level, tool, ...(why ? { why } : {}) });

/** Shells are kept by the process, and one process holds several bodies: a body sees and ends only its own. */
const shells = new Map<string, Set<string>>();
const endShell = (process_id: string): Promise<unknown> => dispatchPtyShellTool('PtyShellKill', { process_id, signal: 'SIGKILL' })
  .catch((e: unknown) => debug.log('capsule.tools', 'shell-not-ended', { process_id, error: String(e).slice(0, 200) }));
export async function endBodyShells(cwd: string): Promise<void> {
  const mine = shells.get(cwd);
  shells.delete(cwd);
  for (const process_id of mine ?? []) await endShell(process_id);
  if (mine?.size) debug.log('capsule.tools', 'shells-ended', { cwd, shells: mine.size });
}
/** An open shell stands in the same closed place as a single command, with the same folders to write in. */
function closedStart(cwd: string, args: Record<string, unknown>, place?: CapsuleShellConfinement): Record<string, unknown> {
  if (!place?.login || typeof args.cmd !== 'string' || process.platform === 'win32') return args; // Windows has no closed place: the environment alone names no login
  // A command line without arguments goes through a shell, and a program with arguments does not: the terminal's own reading of the two, made before the closed place.
  const { file, args: words } = resolveSpawnShape({ ...args, cmd: args.cmd, args: Array.isArray(args.args) ? args.args.map(String) : undefined });
  const inside = args.workdir === undefined ? [file, ...words] : ['/bin/sh', '-c', 'cd -- "$1" && shift && exec "$@"', 'sh', resolve(cwd, String(args.workdir)), file, ...words]; // the closed place starts in the checkout
  const { command } = applySandbox({ command: inside, cwd, sandbox: 'strict', terminal: true,
    extraWriteDirs: [place.artifactsDir, place.scratchDir, ...(place.gitMetadataDirs ?? [])].filter((d): d is string => !!d),
    denyWriteDirs: place.hookDirs, tempDir: place.scratchDir, hidden: place.login.hidden });
  return { ...args, cmd: command[0], args: command.slice(1) };
}
async function callShell(cwd: string, name: string, args: Record<string, unknown>, committerName?: string, place?: CapsuleShellConfinement): Promise<unknown> {
  const mine = shells.get(cwd) ?? shells.set(cwd, new Set()).get(cwd)!;
  if (name === 'PtyShellStart') {
    if (args.sshHost !== undefined) return { error: 'sshHost is not available to a subagent' };
    const env = args.env && typeof args.env === 'object' && !Array.isArray(args.env) ? args.env as Record<string, unknown> : {};
    const started = await dispatchPtyShellTool(name, { ...closedStart(cwd, args, place), env: { ...env, ...(committerName ? { GIT_COMMITTER_NAME: committerName } : {}), ...place?.login?.env }, detach: false, workdir: resolve(cwd, String(args.workdir ?? '.')) }) as { output: string };
    const id = /process_id=(\S+)/.exec(started.output)?.[1];
    // The turn may have ended while this shell was opening. Nobody knows it then, and a finished batch waited for it for hours (1 Jan: three seats).
    if (id && shells.get(cwd) !== mine) {
      await endShell(id);
      debug.log('capsule.tools', 'late-shell-ended', { cwd, process_id: id });
      return { error: 'the turn that opened this shell has ended' };
    }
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
export function capsuleTools(level: IsolationLevel, cwd: string, all: ToolSet, overlay?: ToolSet, committerName?: string, place?: CapsuleShellConfinement, named: readonly string[] = []): ToolSet {
  const has = (name: string) => allowed.has(name) || named.includes(name), looks = (name: string) => reads.has(name) || named.includes(name);
  const open = level === 'L2b' ? buildPtyShellSpecs().filter(s => shell.has(s.name)) : [];
  const own = overlay?.specs.filter(s => has(s.name)) ?? [];
  const specs = [...own, ...all.specs.filter(s => has(s.name) && (level === 'L2b' || (level === 'L2a' && !overlay && !shell.has(s.name)) || looks(s.name)) && !own.some(o => o.name === s.name)), ...open];
  debug.log('capsule.tools', 'given', { level, tools: specs.length, named: named.join(' ') });
  return {
    specs,
    async dispatch(name, args, context) {
      if (!has(name)) return refused(level, name, `A helper is not given this tool. ${INSTEAD}`);
      const actions = only.get(name);
      if (actions && !actions.includes(String(args.action ?? actions[0]).trim())) return refused(level, name, `A helper only reads with this tool (action: ${actions.join(', ')}). ${INSTEAD}`);
      const loginPlace = loginPlaceReject(place?.login, name, args, cwd);
      if (loginPlace) return { code: 'workspace-tool-refused', level, tool: name, why: loginPlace };
      if (own.some(o => o.name === name)) return overlay!.dispatch(name, args, context);
  if (level === 'L2b') return shell.has(name) ? callShell(cwd, name, args, committerName, place).catch((e: unknown) => ({ error: String(e) })) : all.dispatch(name, args, context);
      if (level === 'L2a' && !overlay && !shell.has(name)) return all.dispatch(name, args, context);
      return looks(name) ? all.dispatch(name, args, context) : refused(level, name);
    },
  };
}
