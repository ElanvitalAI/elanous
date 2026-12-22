// Only the brain is synthetic: handler:body -> dispatchAgent -> CLI tools -> real files/shell/git.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createBodyHandler, graphSubagentDoor } from '../../../graph-runner/body-handler.js';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { fakeEnv } from '../../simkit/fake-env.js';

const id = 'GOAL-SUBAGENT-BODY-TOOLS-PROOF';
const repo = join(import.meta.dir, '../../../..');
type Call = { name: string; args: Record<string, unknown> };
const bash = (command: string): Call => ({ name: 'Bash', args: { command } });
const write = (content: string): Call => ({ name: 'Write', args: { file_path: 'cell.txt', content } });
const read: Call = { name: 'Read', args: { file_path: 'cell.txt' } };

async function exercise(root: string, edge: string) {
  const workdir = join(root, 'work');
  mkdirSync(workdir, { recursive: true });
  const receipts: unknown[] = [];
  const toolFailures: unknown[] = [];
  const controller = new AbortController();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: workdir, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Sim');
  git('config', 'user.email', 'sim@example.invalid');
  git('checkout', '-b', 'OP/subagent-proof');
  const remote = join(root, 'remote.git');
  execFileSync('git', ['init', '--bare', '-q', remote]);
  git('remote', 'add', 'origin', remote);
  const specsSeen = new Set<string>();
  let calls: Call[] = [];
  const marker = 'made';
  const provider: LLMProvider = {
    name: 'fake', defaultModel: 'fake-model', available: () => true,
    async *chat() {},
    async *streamChat(_messages, opts) {
      for (const spec of opts?.tools ?? []) specsSeen.add(spec.name);
      const call = calls.shift();
      if (call) yield { type: 'tool_call', id: `call-${calls.length}`, ...call } as LLMStreamEvent;
      else yield { type: 'text', delta: 'Completed the requested operation.' };
    },
  };
  const door = graphSubagentDoor(async (args, opts) => {
    const factory = opts.buildChildToolCatalog;
    if (!factory || !opts.inheritGeneralPurposeToolCatalog || args.isolation !== 'cwd' || !opts.cwd)
      throw new Error('Missing workdir-bound implementation catalog');
    return dispatchAgent(args, { ...opts, provider,
      buildChildToolCatalog: cwd => {
        const catalog = factory(cwd);
        return { ...catalog, dispatch: async (name, args) => {
          const result = await catalog.dispatch(name, args);
          receipts.push({ name, result });
          if (name === 'Bash' && (result as { exitCode: number }).exitCode !== 0) toolFailures.push(result);
          if (result && typeof result === 'object' && 'error' in result) toolFailures.push(result);
          if (edge === 'abort') controller.abort();
          return result;
        } };
      },
    });
  }, provider, {}, () => 1);
  const handler = createBodyHandler({ doors: { subagent: door }, installed: () => true });
  async function run(verb: string, dir = workdir) {
    const result = await handler({ graphId: id, runId: `${edge}-${verb}`, nodeId: verb, outputs: {},
      input: { body: 'subagent', goal: `Perform ${verb} on cell.txt.`, workdir: dir },
      nodeInput: { allow_fallback: false }, signal: controller.signal });
    receipts.push({ verb, result });
    if (edge !== 'abort' && (!result.ok || result.outcome !== 'done')) throw new Error(JSON.stringify(result));
    return result;
  }
  if (edge === 'abort') {
    calls = [write('before-abort'), bash('touch forbidden-after-abort')];
    const cancelled = await run('make');
    if (cancelled.outcome !== 'failed') throw new Error('Cancelled body reported completion');
    if (!existsSync(join(workdir, 'cell.txt')) || existsSync(join(workdir, 'forbidden-after-abort')))
      throw new Error('Cancellation did not stop tools after the first effect');
  } else if (edge === 'cwd') {
    // Two node workdirs with the same relative filename; neither may inherit the parent's cwd.
    const other = join(root, 'other'); mkdirSync(other);
    calls = [write('first'), read]; await run('make');
    calls = [write('second'), read]; await run('execute', other);
    if (readFileSync(join(workdir, 'cell.txt'), 'utf8') !== 'first' || readFileSync(join(other, 'cell.txt'), 'utf8') !== 'second')
      throw new Error('Node tool catalogs shared a working directory');
  } else {
    const verbs = (parse(readFileSync(join(repo, 'graphs/units/verbs/verbs.yaml'), 'utf8')) as { verbs: { verb: string }[] }).verbs;
    const actions: Record<string, Call[]> = {
      watch: [write(marker), read], research: [read], decide: [read],
      make: [read, { name: 'Edit', args: { file_path: 'cell.txt', old_string: marker, new_string: 'implemented' } },
        { name: 'Write', args: { file_path: 'cell.test.ts', content: `import { test, expect } from 'bun:test';\nimport { readFileSync } from 'node:fs';\ntest('cell', () => expect(readFileSync('cell.txt', 'utf8')).toBe('implemented'));\n` } }],
      execute: [bash('git add cell.txt cell.test.ts'), bash('git commit -m "Implement trivial cell"'), bash('git push origin HEAD')],
      verify: [bash('bun test ./cell.test.ts'), bash('git log -1 --format=%s')],
      remember: [{ name: 'Write', args: { file_path: 'receipt.txt', content: 'Trivial cell implemented on OP/subagent-proof' } }],
    };
    for (const { verb } of verbs) {
      if (!actions[verb]) throw new Error(`Uncovered verb ${verb}`);
      calls = [...actions[verb]!, { name: 'Write', args: { file_path: `${verb}.receipt.txt`, content: `${verb} completed` } }];
      await run(verb);
      if (readFileSync(join(workdir, `${verb}.receipt.txt`), 'utf8') !== `${verb} completed`) throw new Error(`Missing ${verb} receipt`);
    }
    if (git('show', 'HEAD:cell.txt') !== 'implemented' || git('branch', '--show-current') !== 'OP/subagent-proof')
      throw new Error('Missing committed branch candidate');
    const remoteHead = execFileSync('git', ['--git-dir', remote, 'rev-parse', 'refs/heads/OP/subagent-proof'], { encoding: 'utf8' }).trim();
    if (remoteHead !== git('rev-parse', 'HEAD')) throw new Error('The branch was not pushed');
  }
  if (toolFailures.length) throw new Error(JSON.stringify(toolFailures));
  for (const name of ['Read', 'Write', 'Bash']) if (!specsSeen.has(name)) throw new Error(`Brain lacks ${name}`);
  return { receipts, tools: [...specsSeen], branch: git('branch', '--show-current') };
}

if (import.meta.main) {
  try { console.log(JSON.stringify(await exercise(process.argv[2]!, process.argv[3]!))); }
  catch (error) { console.error(error); process.exitCode = 1; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id, title: 'All seven verbs use implementation tools and leave a committed branch candidate', edge: 'happy' },
  { id: 'SUBAGENT-BODY-TOOLS-WORKDIR', title: 'Identical relative paths in different node workdirs stay isolated', edge: 'cwd' },
  { id: 'SUBAGENT-BODY-TOOLS-ABORT', title: 'Parent cancellation stops the next implementation tool effect', edge: 'abort' },
].map(({ id, title, edge }) => ({ id, title, async run(ctx) {
  const root = join(ctx.universeRoot, edge); mkdirSync(root, { recursive: true });
  try {
    const output = execFileSync(process.execPath, [import.meta.path, root, edge], { encoding: 'utf8', env: fakeEnv({
      PATH: process.env.PATH, HOME: root, TMPDIR: root, ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit',
    }) });
    ctx.recorder.event('subagent-tools', JSON.parse(output.trim().split('\n').at(-1)!));
    return { ok: true };
  } catch (error) { return simWorldFailure(String(error), 'Expected successful body tool receipts'); }
} }));
