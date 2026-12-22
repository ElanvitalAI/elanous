import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { HeavyMake, loadHeavyMakePolicy } from '../../../agent/heavy-make.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

const happy = 'GOAL-SUBAGENT-HEAVY-MAKE-TESTS-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [happy, `${happy}-TOKEN`, `${happy}-EMPTY`, `${happy}-TIMEOUT`].map(id => ({
  id, title: 'Heavy make: real edit/test/repair entry and fail-closed budget edges',
  async run(ctx) {
    const cwd = join(ctx.universeRoot, 'repo');
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(cwd, file)), { recursive: true }); writeFileSync(join(cwd, file), text);
    };
    const testFiles = ['test/a.test.ts', 'test/b.test.ts'];
    for (const file of ['scripts/ratchets/always-ratchets.test.ts', 'test/rules-contract.test.ts']) {
      write(file, "import {test,expect} from 'bun:test'; import {a} from '../../src/a'; test('ratchet',()=>expect(Number.isInteger(a)).toBe(true));".replace("../../src/a", file.startsWith('test/') ? '../src/a' : '../../src/a'));
    }
    if (id.endsWith('-TIMEOUT')) {
      const heavy = new HeavyMake({ testFiles }, cwd, new AbortController().signal,
        { ...loadHeavyMakePolicy(), tool_ms: 1, wall_ms: 100 });
      let message = '';
      try { await heavy.run(() => heavy.tool(() => new Promise(() => {})), () => {}); }
      catch (error) { message = String(error); }
      ctx.recorder.event('timeout', { message, aborted: heavy.signal.aborted });
      return message.includes('tool timeout') && heavy.signal.aborted ? { ok: true }
        : { ok: false, diff: `Expected tool timeout, got ${message}` };
    }
    let calls = 0, edits = 0, feedback = false, twoFailures = false;
    const registry = new AgentRegistry();
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake-model', available: () => true, async *chat() {},
      async *streamChat(messages) {
        calls++;
        feedback ||= JSON.stringify(messages).includes('Tests failed. Fix the implementation');
        twoFailures ||= JSON.stringify(messages).includes('2 fail');
        if (id.endsWith('-TOKEN')) yield { type: 'usage', usage: { provider: 'openai', inputTokens: loadHeavyMakePolicy().tokens } } as LLMStreamEvent;
        if (calls === 1 || (feedback && calls === 3)) yield {
          type: 'tool_call', id: `edit-${calls}`, name: 'Edit', args: { repair: calls === 3 },
        } as LLMStreamEvent;
        else yield { type: 'text', delta: 'Implementation complete.' } as LLMStreamEvent;
      },
    };
    const { task, events } = registry.spawn({
      definition: { name: 'implementer', systemPrompt: 'Implement and repair.', tools: ['Edit', 'Bash'] },
      prompt: 'Implement a and b with their tests.', cwd, provider,
      heavyMake: { testFiles: id.endsWith('-EMPTY') ? [] : testFiles },
      tools: [{ name: 'Edit', description: 'Write the fixture patch', parameters: { type: 'object' } },
        { name: 'Bash', description: 'Execution capability', parameters: { type: 'object' } }],
      dispatchTool: async (_name, args) => {
        edits++;
        for (const name of ['a', 'b']) {
          write(`src/${name}.ts`, `export const ${name} = ${args.repair ? 2 : 1};`);
          if (!args.repair) write(`test/${name}.test.ts`, `import {test,expect} from 'bun:test'; import {${name}} from '../src/${name}'; test('${name}',()=>expect(${name}).toBe(2));`);
        }
        return 'Files written';
      },
    });
    for await (const _ of events) { /* real registry terminal */ }
    const green = task.result?.includes('heavy-make GREEN') === true;
    ctx.recorder.event('heavy-result', { state: task.state, error: task.error, green, edits, feedback });
    let ok: boolean;
    if (id === happy) ok = green && feedback && twoFailures && edits === 2 && ['a', 'b'].every(n => readFileSync(join(cwd, `src/${n}.ts`), 'utf8').includes('= 2'));
    else if (id.endsWith('-TOKEN')) ok = !green && task.state === 'error' && !!task.error?.includes('token budget') && edits === 0;
    else if (id.endsWith('-EMPTY')) ok = !green && task.state === 'error' && calls === 0;
    else ok = false;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ id, state: task.state, error: task.error, green, edits, feedback }) };
  },
}));
