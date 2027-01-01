// SUBAGENT-NO-LIMITS: which tools a subagent body really holds at each level, and that its open shells are its own and end with it.
// Real: the batch entry, the capsule driver, the command line's tool catalogue, the policy, a terminal process. Synthetic: the brain, git's remote.
import { AgentRegistry } from '../../../agent/registry.js';
import { dispatchPtyShellTool } from '../../../boot/daemon-tools/pty-shell.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { tierModel } from '../../../llm/model-defaults.js';
import { liveCapsuleAgentOptions } from '../../../worker/fleet-subagent-capsule.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { runLadderBatch } from './capsule-isolation-ladder.js';

const MODEL = tierModel('best');
type Call = [name: string, args: Record<string, unknown>];
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await Bun.sleep(50); return ok(); };

/** One body per level; `plan` is what its brain calls. Every answer is kept, whatever the body was offered. */
export async function bodies(root: string, plan: Record<string, readonly Call[]>, goalText = '') {
  // What the driver really starts a body with, after every wrapper: the last door before a tool.
  const registry = new AgentRegistry(), spawn = registry.spawn.bind(registry), doors = new Map<unknown, NonNullable<Parameters<typeof spawn>[0]['dispatchTool']>>();
  registry.spawn = opts => { doors.set(opts.provider, opts.dispatchTool!); return spawn(opts); };
  const live = await liveCapsuleAgentOptions(), offered: Record<string, string[]> = {}, got: Record<string, string[]> = {};
  const levels = Object.keys(plan), tags = { L0: ['verb:watch'], L1: ['verb:research', 'repo:read'], L2a: ['verb:make'], L2b: ['verb:make', 'path:src'] };
  await runLadderBatch(root, levels.map(level => ({ id: level, goal: `Work at ${level}.${goalText}`, isolationTags: tags[level as keyof typeof tags], files: [level] })), () => undefined, body => {
    const level = body.workdir.workspace!.level, options = live(body), calls = [...plan[level]!];
    got[level] = [];
    let asked = false;
    const provider: LLMProvider = { name: 'zai', defaultModel: MODEL, available: () => true, async *chat() { /* unused */ },
      async *streamChat(messages, opts) {
        offered[level] ??= opts?.tools?.map(t => t.name).sort() ?? [];
        // what the brain reads back is the answer, whichever door gave it
        if (asked) got[level]!.push(JSON.stringify(messages.flatMap(m => typeof m.content === 'string' ? [] : m.content).filter(b => b.type === 'tool_result').at(-1)));
        // The loop itself drops a call to a tool it never offered, so the body's own door is asked for those directly.
        while (calls[0] && !offered[level]!.includes(calls[0][0])) got[level]!.push(JSON.stringify(await doors.get(provider)!(...calls.shift()!)));
        const call = calls.shift(); asked = !!call;
        const ids = [...got[level]!.join('\n').matchAll(/PtyShellStart process_id=([\w-]+)/g)].map(m => m[1]);
        const args = call?.[1].process_id === 'OWN' ? { ...call[1], process_id: ids.at(-1) } : call?.[1];
        yield (call ? { type: 'tool_call', id: `c${calls.length}`, name: call[0], args } : { type: 'text', delta: 'Done.' }) as LLMStreamEvent;
      } };
    return { ...options, provider, definition: { ...options.definition, model: MODEL } };
  }, registry);
  return { offered, got };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SUBAGENT-TOOLS-PROOF',
  title: 'Every level holds the reading tools, and none holds one that starts a body, needs a person or spends money',
  async run(ctx) {
    const saved = process.env.TAVILY_API_KEY; process.env.TAVILY_API_KEY = 'sim';
    try {
      const look: Call = ['elanous_skills_list', {}], file: Call = ['Read', { file_path: 'note' }], open: Call = ['PtyShellStart', { cmd: 'true' }], child: Call = ['Agent', { prompt: 'x' }];
      const { offered, got } = await bodies(ctx.universeRoot, { L0: [['logs_query', {}], look, file], L1: [look, file, ['Bash', { command: 'true' }]], L2a: [look, file, open], L2b: [look, child, ['Bash', { command: 'echo here' }]] });
      ctx.recorder.event('subagent.tools', { offered, got });
      const has = (level: string, ...names: string[]) => names.filter(n => !offered[level]?.includes(n));
      const reads = ['WebSearch', 'firecrawl', 'DocsSearch', 'DirectiveSearch', 'memory_recall', 'ops_status', 'logs_query', 'release_status', 'elanous_skills_list'];
      const files = ['Read', 'Grep', 'Glob', 'ListDir'], writes = ['Write', 'Edit', 'Bash'];
      const missing = [has('L0', 'logs_query', 'ops_status', 'self_recall', 'memory_recall', 'release_status', 'ops_seats', 'decisions_pending', 'proact_meter', 'context_now'), has('L1', ...reads, ...files), has('L2a', ...reads, ...files, ...writes), has('L2b', ...reads, ...files, ...writes, 'PtyShellStart', 'PtyShellPoll')];
      const never = ['Agent', 'SpawnCodingAgentHeadless', 'DriveCodingAgentHeadless', 'browser', 'RelayShellPrompt', 'creative_generate', 'app_deploy', 'release_change'];
      const given = Object.values(offered).flat().filter(n => never.includes(n));
      const extra = [...writes, 'PtyShellStart'].filter(n => offered.L0!.includes(n) || offered.L1!.includes(n));
      extra.push(...['WebSearch', 'firecrawl', 'DocsSearch', 'DirectiveSearch', 'elanous_skills_list', ...files].filter(n => offered.L0!.includes(n)));
      const refused = (text?: string) => !!text?.includes('workspace-tool-refused');
      const answers = [got.L0!.map(refused), got.L1!.map(refused), got.L2a!.map(refused), got.L2b!.map(refused)];
      const want = [[false, true, true], [false, false, true], [false, false, true], [false, true, false]];
      return !missing.flat().length && !given.length && !extra.length && JSON.stringify(answers) === JSON.stringify(want)
        && got.L1![1]!.includes('base') && got.L2b![2]!.includes('here') ? { ok: true }
        : simWorldFailure('a level holds the wrong tools', JSON.stringify({ missing, given, extra, answers }));
    } finally { if (saved === undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY = saved; }
  },
}, {
  id: 'GOAL-SUBAGENT-TOOLS-PROOF-SHELL',
  title: 'A long command goes on in the body’s own shell, is followed there, and ends with the body',
  async run(ctx) {
    const mine = { cmd: 'echo pid=$$; echo started; sleep 300', yield_time_ms: 600 }, pidOf = (text: string) => Number(/pid=(\d+)/.exec(text)?.[1] ?? 0);
    const neighbour = await dispatchPtyShellTool('PtyShellStart', mine) as { output: string };
    const id = /process_id=(\S+)/.exec(neighbour.output)![1]!;
    try {
      const { got } = await bodies(ctx.universeRoot, { L2b: [['PtyShellStart', mine], ['PtyShellPoll', { process_id: 'OWN' }], ['PtyShellList', {}], ['PtyShellKill', { process_id: id }]] });
      ctx.recorder.event('subagent.shell', got);
      const [start, poll, list, kill] = got.L2b!;
      const pid = pidOf(start!);
      const ended = pid > 0 && await until(() => !alive(pid));
      const kept = alive(pidOf(neighbour.output));
      return start!.includes('started') && poll!.includes('status=running') && !list!.includes(id) && list!.includes('running') && kill!.includes('unknown process_id') && ended && kept ? { ok: true }
        : simWorldFailure(`the shell is not the body’s own: ${JSON.stringify({ got, pid, ended, kept })}`);
    } finally { await dispatchPtyShellTool('PtyShellKill', { process_id: id, signal: 'SIGKILL' }).catch(() => undefined); }
  },
}, {
  id: 'GOAL-SUBAGENT-TOOLS-PROOF-SHELL-WAYS',
  title: 'An open shell takes a command line, a program with arguments and a folder, and ^C reaches it',
  async run(ctx) {
    const start = (args: Record<string, unknown>): Call => ['PtyShellStart', { yield_time_ms: 600, ...args }];
    const { got } = await bodies(ctx.universeRoot, { L2b: [
      ['Bash', { command: 'mkdir -p "sub dir" && pwd' }], start({ cmd: 'echo "line $((1+1))" && echo kept > line.txt && cat line.txt' }), start({ cmd: 'sh', args: ['-c', 'echo "words: $1"', 'sh', 'a  b; c'] }),
      start({ cmd: 'pwd', workdir: 'sub dir' }), start({ cmd: 'echo "here: $PWD" > in-sub.txt; cat in-sub.txt', workdir: 'sub dir' }), start({ cmd: 'pwd', workdir: 'not-there' }),
      start({ cmd: 'echo waiting; sleep 200; echo not reached' }), ['PtyShellSend', { process_id: 'OWN', input: '\u0003', yield_time_ms: 1500 }], ['PtyShellPoll', { process_id: 'OWN', yield_time_ms: 500 }]] });
    ctx.recorder.event('subagent.shell-ways', got);
    const [, line, words, folder, inFolder, noFolder, waiting, , after] = got.L2b!;
    const seen = { line: line!.includes('line 2') && line!.includes('kept'), words: words!.includes('words: a  b; c'), folder: /\/sub dir/.test(folder!), inFolder: /here: [^"]*\/sub dir/.test(inFolder!),
      noFolder: !/exited 0/.test(noFolder!), waiting: waiting!.includes('waiting'), stopped: after!.includes('status=exited') && !got.L2b!.at(-2)!.includes('not reached') };
    return Object.values(seen).every(Boolean) ? { ok: true } : simWorldFailure(JSON.stringify({ seen, got: got.L2b }));
  },
}];
