import { runGitCommand } from '../../../git-fs/runner.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BackgroundTaskView } from '../../../worker/capsule-background-wait.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-BG-SUBAGENT-WAIT-1-ENTERPRISE',
  title: 'Observe child harness turn end with concurrent background agents',
  async run(ctx) {
    const { continueAfterBackgroundSubagents } = await import('../../../cli/agent-cli.js');
    const { HARNESS_POLICY_ENV } = await import('../../../self-implement/harness-policy.js');
    const { buildUserConfig } = await import('../../../user-config.js');
    const head = runGitCommand(import.meta.dir, ['rev-parse', 'HEAD'], { encoding: 'utf-8' }).stdout.trim();
    if (!/^[0-9a-f]{40}$/.test(head)) return { ok: false, diff: 'Missing checkout head' };
    const command = 'eln sim run enterprise/CHILD-HARNESS-BG-SUBAGENT-WAIT-1 --cell CHILD-HARNESS-BG-SUBAGENT-WAIT-1';
    const policyPath = join(ctx.universeRoot, 'wait.yaml');
    writeFileSync(policyPath, `drivers:
  child-harness:
    background_wait: { poll_ms: 1000, max_wait_min: 0.05, max_rounds: 1, result_chars: 200 }
`);

    // At turn end both children are live. Vary completion order and leave one overdue every third seed.
    const timeout = ctx.seed % 3 === 0;
    const order = ctx.seed % 3 === 2 ? ['check', 'scene'] : ['scene', 'check'];
    const tasks = new Map<string, BackgroundTaskView>();
    for (const id of ['scene', 'check']) tasks.set(id, { id, background: true, state: 'running' });
    const results: string[][] = [];
    let elapsed = 0;
    const previous = process.env[HARNESS_POLICY_ENV];
    process.env[HARNESS_POLICY_ENV] = 'CHILD_HARNESS_END';
    try {
      await continueAfterBackgroundSubagents(buildUserConfig(join(ctx.universeRoot, 'config.yaml')), false, {
        registry: { list: () => [...tasks.values()], get: id => tasks.get(id) },
        sessionId: 'capsule-wait',
        policyPath,
        now: () => elapsed,
        sleep: async ms => {
          elapsed += ms;
          const id = order.shift();
          if (id && !(timeout && id === 'check')) {
            tasks.set(id, { id, background: true, state: 'done', result: id + ' verified' });
          }
        },
        runTurn: async text => { results.push(text.split('\n').filter(line => line.startsWith('- subagent '))); },
      });
    } finally {
      if (previous === undefined) delete process.env[HARNESS_POLICY_ENV];
      else process.env[HARNESS_POLICY_ENV] = previous;
    }
    ctx.recorder.event('capsule.turn-end', { head, command, seed: ctx.seed, elapsed, results });
    const expected = [[
      '- subagent scene · done: scene verified',
      timeout ? '- subagent check · still running past the wait — finish without it or report it.'
        : '- subagent check · done: check verified',
    ]];
    if (elapsed !== (timeout ? 3000 : 2000) || JSON.stringify(results) !== JSON.stringify(expected)) {
      return { ok: false, diff: `After ${elapsed}ms expected ${JSON.stringify(expected)}, got ${JSON.stringify(results)}` };
    }
    return { ok: true };
  },
}];
