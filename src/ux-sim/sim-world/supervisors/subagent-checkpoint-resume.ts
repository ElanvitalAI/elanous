// Real AgentRegistry entry, synthetic provider, real Git edits and process loss.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentRegistry } from '../../../agent/registry.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import type { AgentSpawnOpts } from '../../../agent/types.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import type { SimWorldScenario } from '../types.js';

const plan = Array.from({ length: 7 }, (_, i) => `${i + 1}. Write file ${i + 1}`).join('\n');
function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, env: process.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
export async function execute(cwd: string, root: string, fault?: 'kill' | 'abort', checkpointId = 'cell') {
  const previous = getTestStateRoot();
  setTestStateRoot(root);
  let step = 1, initialized = false;
  let running: ReturnType<AgentRegistry['spawn']>;
  const scriptEnv = {
    ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify({ when: '', name: 'Edit', args: {} }),
    ELANOUS_TEST_FAKE_LLM_RESPONSE: '',
    ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES: '[]',
  };
  const previousEnv = Object.fromEntries(Object.keys(scriptEnv).map(key => [key, process.env[key]]));
  Object.assign(process.env, scriptEnv);
  const edits: number[] = [];
  const registry = new AgentRegistry();
  const options: AgentSpawnOpts = {
    checkpointId, cwd, prompt: plan,
    definition: { name: 'implementer', systemPrompt: 'Complete each step and report progress.', tools: ['Edit'], omitInheritedContext: true },
    tools: [{ name: 'Edit', description: 'Write file', parameters: { type: 'object' } }],
    dispatchTool: async () => {
      if (!initialized) {
        initialized = true;
        const resume = running.task.messages.map(m => typeof m.content === 'string' ? m.content : '').join('\n').match(/Resume at step (\d+)/);
        step = resume ? Number(resume[1]) : 1;
      }
      const n = step++;
      // Faults enter at real tool dispatch, after the preceding durable boundary.
      if (n === 4 && fault) {
        if (fault === 'kill') process.kill(process.pid, 'SIGKILL');
        registry.abort(running.task.id);
        throw new Error('Synthetic timeout at step 4');
      }
      edits.push(n);
      writeFileSync(join(cwd, `f${n}.txt`), `step ${n}\n`);
      process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = n === 7
        ? 'All seven files completed.' : `Finished file ${n}; still working.`;
      return 'written';
    },
    provider: testFakeLlmProvider,
  };
  try {
    running = registry.spawn(options);
    const { task, events } = running;
    for await (const _ of events) { /* drain real runtime */ }
    return { task, edits };
  } finally {
    setTestStateRoot(previous ?? null);
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

const cases = ['host-loss', 'timeout', 'stale-head', 'dirty-workspace'] as const;
const recoveryScenarios: readonly SimWorldScenario[] = cases.map(kind => ({
  id: kind === 'host-loss' ? 'GOAL-SUBAGENT-CHECKPOINT-RESUME-PROOF' : `SUBAGENT-CHECKPOINT-${kind.toUpperCase()}`,
  title: `Durable subagent recovery: ${kind}`,
  async run(ctx) {
    const source = join(ctx.universeRoot, 'source');
    const target = join(ctx.universeRoot, 'replacement');
    const baseline = join(ctx.universeRoot, 'baseline');
    let root = join(ctx.universeRoot, 'state');
    mkdirSync(source, { recursive: true });
    git(source, 'init');
    git(source, '-c', 'user.name=Simulation', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-m', 'base');
    git(ctx.universeRoot, 'clone', source, target);
    git(ctx.universeRoot, 'clone', source, baseline);
    if (kind === 'host-loss') {
      const module = fileURLToPath(import.meta.url);
      try {
        execFileSync(process.execPath, ['-e', `import { execute } from ${JSON.stringify(module)}; await execute(${JSON.stringify(source)}, ${JSON.stringify(root)}, 'kill');`],
          { cwd: source, env: process.env, stdio: 'pipe', timeout: 30000 });
        return { ok: false, diff: 'Child did not die at step 4' };
      } catch (error) {
        if ((error as { signal?: string }).signal !== 'SIGKILL') throw error;
      }
    } else {
      const interrupted = await execute(source, root, 'abort');
      if (interrupted.task.state !== 'aborted') return { ok: false, diff: 'Timeout did not abort the real runner' };
    }
    const checkpointPath = join(root, 'nexus', 'agent-checkpoints', 'cell', 'checkpoint.json');
    const saved = JSON.parse(readFileSync(checkpointPath, 'utf8'));
    if (saved.receipt.doneSteps !== 3 || !saved.attemptAt || !saved.patch.includes('f3.txt')) return { ok: false, diff: 'Step 3 was not durably committed before step 4' };
    if (kind === 'host-loss') {
      root = join(ctx.universeRoot, 'replacement-state');
      const directory = join(root, 'nexus', 'agent-checkpoints', 'cell');
      mkdirSync(directory, { recursive: true });
      copyFileSync(checkpointPath, join(directory, 'checkpoint.json'));
    }
    if (kind === 'stale-head') git(target, '-c', 'user.name=Simulation', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-m', 'changed base');
    if (kind === 'dirty-workspace') writeFileSync(join(target, 'local.txt'), 'preserve me');
    const resumed = await execute(kind === 'timeout' ? source : target, root);
    ctx.recorder.event('checkpoint-recovery', { kind, edits: resumed.edits, receipt: resumed.task.checkpointReceipt, error: resumed.task.error });
    if (kind === 'stale-head' || kind === 'dirty-workspace') {
      const expected = kind === 'stale-head' ? 'base or schema mismatch' : 'workspace conflict';
      return resumed.task.state === 'error' && resumed.edits.length === 0 && resumed.task.error?.includes(expected)
        && (kind !== 'dirty-workspace' || readFileSync(join(target, 'local.txt'), 'utf8') === 'preserve me')
        ? { ok: true } : { ok: false, diff: 'Unsafe recovery was not refused before effects' };
    }
    const uninterrupted = await execute(baseline, root, undefined, 'baseline');
    const actualCwd = kind === 'timeout' ? source : target;
    const identical = Array.from({ length: 7 }, (_, i) => `f${i + 1}.txt`).every(file =>
      readFileSync(join(actualCwd, file), 'utf8') === readFileSync(join(baseline, file), 'utf8'));
    const replay = await execute(actualCwd, root);
    if (replay.edits.length || replay.task.result !== resumed.task.result) return { ok: false, diff: 'Completed checkpoint was executed again' };
    const finalPatch = JSON.parse(readFileSync(join(root, 'nexus', 'agent-checkpoints', 'cell', 'checkpoint.json'), 'utf8')).patch;
    const baselinePatch = JSON.parse(readFileSync(join(root, 'nexus', 'agent-checkpoints', 'baseline', 'checkpoint.json'), 'utf8')).patch;
    const receipt = resumed.task.checkpointReceipt;
    return identical && finalPatch === baselinePatch && uninterrupted.task.state === 'done' && resumed.task.state === 'done'
      && JSON.stringify(resumed.edits) === '[4,5,6,7]' && receipt?.resumeCount === 1 && receipt.doneSteps === 7 && receipt.lostMinutes > 0
      ? { ok: true } : { ok: false, diff: 'Recovery repeated steps, lost edits or omitted receipt metrics' };
  },
}));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...recoveryScenarios,
  { ...recoveryScenarios[0]!, id: 'GOAL-SUBAGENT-CHECKPOINT-RESUME-FIX-PROOF' },
];
