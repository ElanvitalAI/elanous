// SUBAGENT-CONTEXT-RECALL (12-23). A real body worked 68 minutes and wrote no product code. After a compaction it asked for its archive, as
// its notes told it to, and the repair phase refused the call; it then read one file 20 times. 81 of its 117 shell results held the same
// text twice, so the 8,000 character limit cut them at about 90 lines. Both scenes drive the live registry and tool loop.
import assert from 'node:assert/strict';
import { AgentRegistry } from '../../../agent/registry.js';
import { CONTEXT_TOOL } from '../../../agent/context.js';
import type { LLMMessage, LLMProvider, LLMStreamEvent } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

const last = (messages: LLMMessage[]): string => {
  const found = messages.flatMap(m => typeof m.content === 'string' ? [] : m.content.flatMap(b => b.type === 'tool_result' && typeof b.content === 'string' ? [b.content] : []));
  return found.at(-1) ?? '';
};
type Step = { name: string; args: Record<string, unknown>; say?: string };
const checkpointOf = (messages: LLMMessage[]): string => messages.map(m => typeof m.content === 'string' && m.role === 'system' ? m.content : '').find(t => t.includes('Latest archive: ')) ?? '';

/** Not a shell: its `stdout` is a count of its own that `output` happens to contain. */
const CENSUS = { stdout: '3', stderr: '', output: 'streams 3 of 4' };

/** Runs the steps through a real subagent and returns what the body saw after each one. */
async function body(steps: readonly ((seen: readonly string[], checkpoint: string) => Step)[], bash: (command: string) => unknown): Promise<string[]> {
  const seen: string[] = []; let call = 0;
  const provider: LLMProvider = {
    name: 'fake', defaultModel: 'fake-model', available: () => true,
    async *chat() { /* tool path only */ },
    async *streamChat(messages): AsyncGenerator<LLMStreamEvent> {
      if (call) seen.push(last(messages));
      const step = steps[call]?.(seen, checkpointOf(messages));
      if (!step) { yield { type: 'text', delta: 'Done.' }; return; }
      if (step.say) yield { type: 'text', delta: step.say };
      yield { type: 'tool_call', id: `call-${call++}`, name: step.name, args: step.args };
    },
  };
  const spec = (name: string) => ({ name, description: name, parameters: { type: 'object' as const } });
  const { task, events } = new AgentRegistry().spawn({
    definition: { name: 'implementer', systemPrompt: 'Implement the task.', tools: ['Bash', 'Glob', 'Census'], omitInheritedContext: true },
    prompt: 'Implement a.ts.', provider, maxTurns: 20, tools: [spec('Bash'), spec('Glob'), spec('Census')],
    dispatchTool: async (name, args) => name === 'Bash' ? bash(String(args.command)) : name === 'Census' ? CENSUS : 'a.ts',
  });
  for await (const _event of events) { /* drive the real body */ }
  assert.equal(task.state, 'done', task.error);
  return seen;
}
const shell = (stdout: string, stderr = '', exitCode = 0) => ({ stdout, stderr, output: `${exitCode ? `[exit ${exitCode}]\n` : ''}${[stdout, stderr].filter(Boolean).join('\n')}`, exitCode, timedOut: false });
const scene = (id: string, title: string, run: () => Promise<unknown>): SimWorldScenario => ({ id, title, async run(ctx) {
  try { ctx.recorder.event('recall', { scene: id, seen: await run() }); return { ok: true }; }
  catch (e) { return { ok: false, reason: 'a body lost what it had read', diff: e instanceof Error ? e.message : String(e) }; }
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('SUBAGENT-CONTEXT-RECALL-IN-REPAIR', 'A body whose last command failed can still read its archive and save its notes', async () => {
    const long = `HEAD ${'x'.repeat(20_000)} the line it needs`;
    const seen = await body([
      () => ({ name: 'Bash', args: { command: 'cat long' } }),
      // The body writes past the window: its history goes to the archive, and the next command fails.
      () => ({ name: 'Bash', args: { command: 'bun test a.test.ts' }, say: `BEFORE THE CUT ${'what it found so far. '.repeat(8000)}` }),
      s => ({ name: CONTEXT_TOOL, args: { handle: /handle=(output-[\w-]+)/.exec(s[0]!)![1], offset: 20_000, limit: 100 } }),
      () => ({ name: CONTEXT_TOOL, args: { plan: 'p', decisions: 'd', openFiles: 'a.ts', tests: 'red' } }),
      (_s, checkpoint) => ({ name: CONTEXT_TOOL, args: { handle: /Latest archive: (context-[\w-]+)/.exec(checkpoint)?.[1] ?? 'no compaction happened', offset: 5000, limit: 5000 } }),
      () => ({ name: 'Glob', args: { pattern: '**/*' } }),
    ], c => c === 'cat long' ? shell(long) : shell('0 pass', '1 fail', 1));
    assert.ok(!seen[0]!.includes('the line it needs') || seen[0]!.length < 9_000, 'the long result is cut');
    assert.match(seen[2]!, /the line it needs/);
    assert.deepEqual(JSON.parse(seen[3]!), { ok: true });
    assert.match(seen[4]!, /BEFORE THE CUT/, `what was cut from the history comes back: ${seen[4]!.slice(0, 300)}`);
    assert.match(seen[5]!, /TOOL CALL REJECTED/, 'the phase still refuses a wide search');
    return seen.map(x => x.slice(0, 80));
  }),
  scene('SUBAGENT-CONTEXT-ONE-COPY', 'A shell result reaches the body once, and nothing it says is lost', async () => {
    const page = Array.from({ length: 160 }, (_, i) => `line ${i} of the file the body reads`).join('\n');   // 5.9k characters: fits once, not twice
    const seen = await body(['page', 'newline', 'census', 'both', 'cut'].map(command => () => command === 'census' ? { name: 'Census', args: {} } : { name: 'Bash', args: { command } }),
      c => c === 'page' ? shell(`${page}\n`) : c === 'newline' ? { ...shell('abc\n'), output: 'abc' } : c === 'both' ? shell('1 pass', '2 fail', 1) : { ...shell('all of it'), output: 'part' });
    assert.equal(seen[0]!.split('line 80 of the file').length, 2, seen[0]!.slice(0, 200));
    assert.ok(seen[0]!.includes('line 0 of') && seen[0]!.includes('line 159 of') && !seen[0]!.includes('Full output'));
    assert.deepEqual(JSON.parse(seen[3]!), { exitCode: 1, timedOut: false, output: '[exit 1]\n1 pass\n2 fail' });
    assert.equal(JSON.parse(seen[4]!).stdout, 'all of it', 'a stream the output does not hold stays');
    assert.equal(JSON.parse(seen[1]!).stdout, 'abc\n', 'a line end the output lost is kept');
    assert.deepEqual(JSON.parse(seen[2]!), CENSUS, 'the result of another tool is not touched');
    return seen.map(x => x.length);
  }),
];
