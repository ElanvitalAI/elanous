import { join } from 'node:path';
import { continueAfterBackgroundSubagents } from '../../../cli/agent-cli.js';
import { HARNESS_POLICY_ENV } from '../../../self-implement/harness-policy.js';
import { buildUserConfig } from '../../../user-config.js';
import { loadBackgroundWaitPolicy, type BackgroundTaskView } from '../../../worker/capsule-background-wait.js';
import { workerFleetPolicyPath } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-BG-SUBAGENT-WAIT-3',
  title: 'A capsule delivers a finished receipt once and reports outstanding work through the last allowed round',
  async run(ctx) {
    const policyPath = workerFleetPolicyPath();
    const { maxRounds, maxWaitMs, pollMs } = loadBackgroundWaitPolicy(policyPath);
    const roundMs = Math.ceil(maxWaitMs / pollMs) * pollMs;
    const tasks = new Map<string, BackgroundTaskView>([
      ['quick', { id: 'quick', background: true, state: 'running' }],
      ['slow', { id: 'slow', background: true, state: 'running' }],
    ]);
    const turns: { at: number; content: string }[] = [];
    let clock = 0;
    const previous = process.env[HARNESS_POLICY_ENV];
    try {
      process.env[HARNESS_POLICY_ENV] = 'CHILD_HARNESS_END';
      await continueAfterBackgroundSubagents(buildUserConfig(join(ctx.universeRoot, 'config.yaml')), false, {
        policyPath, sessionId: 'mixed-capsule',
        registry: { list: () => [...tasks.values()], get: id => tasks.get(id) },
        now: () => clock,
        sleep: async ms => {
          clock += ms;
          if (clock === ms) tasks.set('quick', { id: 'quick', background: true, state: 'done', result: 'receipt-42' });
          // The entry point catches hook errors. Check the final clock outside it too.
          if (ms <= 0 || clock > roundMs * maxRounds) throw new Error('Exceeded the capsule wait budget');
        },
        runTurn: async content => { turns.push({ at: clock, content }); },
      });
    } finally {
      if (previous === undefined) delete process.env[HARNESS_POLICY_ENV];
      else process.env[HARNESS_POLICY_ENV] = previous;
    }
    ctx.recorder.event('capsule.mixed-handoff', { clock, turns });
    const ok = maxRounds > 0 && clock === roundMs * maxRounds && turns.length === maxRounds
      && turns.flatMap(({ content }) => content.match(/receipt-42/g) ?? []).length === 1
      && turns.every(({ at, content }, index) =>
        at === (index + 1) * roundMs
        && content.includes('subagent slow · still running past the wait')
        && (index === 0 ? content.includes('subagent quick · done: receipt-42') : !content.includes('subagent quick')));
    return ok ? { ok: true } : {
      ok: false, diff: JSON.stringify({ expectedRounds: maxRounds, roundMs, clock, turns }),
    };
  },
}];
