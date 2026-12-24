// CHILD-HARNESS-BG-SUBAGENT-WAIT-1 (0.4.5 P0 · fleet 12-04: capsules ended turns with background subagents alive and
// pushed nothing — see src/worker/capsule-background-wait.ts). This synthetic scene drives the SHIPPED logic through
// three seeds: a representative turn end, multiple concurrent background children, and a wait-spent handover that names
// the still-running subagent. The head, the command and the result of every seed are recorded in the events ledger.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGitCommand } from '../../../git-fs/runner.js';
import { backgroundResultsTurn, liveBackgroundTasks, loadBackgroundWaitPolicy, waitForBackgroundTasks, type BackgroundTaskView } from '../../../worker/capsule-background-wait.js';
import type { SimWorldScenario } from '../types.js';

const POLICY = { pollMs: 1, maxWaitMs: 4, maxRounds: 3, resultChars: 40 };

function view(id: string, state: string, extra?: Partial<BackgroundTaskView>): BackgroundTaskView {
  return { id, background: true, state, ...extra };
}

const backgroundWaitScenario: SimWorldScenario = {
  id: 'CHILD-HARNESS-BG-SUBAGENT-WAIT-1',
  title: 'A capsule child waits for live background subagents at turn end and hands their results to the next turn',
  async run(ctx) {
    const command = 'eln sim run supervisors/CHILD-HARNESS-BG-SUBAGENT-WAIT-1 --cell CHILD-HARNESS-BG-SUBAGENT-WAIT-1';
    // Seed 1 — a representative turn end: one done, one erroring subagent, both terminal before the wait.
    const registry1 = new Map<string, BackgroundTaskView>([
      ['a1', view('a1', 'done', { description: 'search', result: 'subagent a1 result'.padEnd(64, '.') })],
      ['b1', view('b1', 'error', { description: 'read', error: 'boom' })],
    ]);
    const ids1 = [...registry1.keys()];
    let tick = 0;
    const waited1 = await waitForBackgroundTasks({ ids: ids1, get: (id) => registry1.get(id), policy: POLICY, now: () => tick, sleep: async (ms) => { tick += ms; } });
    const turn1 = backgroundResultsTurn(waited1.finished, waited1.stillRunning, POLICY.resultChars);
    const record1 = { seed: 1, head: 'shipped:src/worker/capsule-background-wait.ts', command, live: liveBackgroundTasks(ids1.map((id) => registry1.get(id)!)).map((t) => t.id),
      finished: waited1.finished.map((t) => [t.id, t.state]), stillRunning: waited1.stillRunning.map((t) => t.id), turn: turn1 };
    ctx.recorder.event('fleet.child-harness-bg-wait', record1);

    // Seed 2 — multiple concurrent background children: three run at once, the slowest settles one poll later.
    const registry2 = new Map<string, BackgroundTaskView>([
      ['a2', view('a2', 'running')], ['b2', view('b2', 'running')], ['c2', view('c2', 'running')],
    ]);
    let now = 0;
    const waited2 = await waitForBackgroundTasks({
      ids: [...registry2.keys()], policy: POLICY, now: () => now,
      get: (id) => registry2.get(id),
      sleep: async (ms) => { now += ms; if (now >= POLICY.pollMs * 2) { registry2.set('a2', view('a2', 'done', { result: 'a2 done' })); registry2.set('b2', view('b2', 'done', { result: 'b2 done' })); } },
    });
    const turn2 = backgroundResultsTurn(waited2.finished, waited2.stillRunning, POLICY.resultChars);
    const record2 = { seed: 2, head: 'shipped:src/worker/capsule-background-wait.ts', command, live: liveBackgroundTasks([...registry2.values()]).length,
      finished: waited2.finished.map((t) => [t.id, t.state]), stillRunning: waited2.stillRunning.map((t) => t.id), turn: turn2 };
    ctx.recorder.event('fleet.child-harness-bg-wait', record2);

    // Seed 3 — the wait is spent: the runner that never settles is handed over by name, never silently dropped.
    const registry3 = new Map<string, BackgroundTaskView>([
      ['a3', view('a3', 'done', { result: 'a3 done' })], ['b3', view('b3', 'running', { description: 'long study' })],
    ]);
    let now3 = 0;
    const waited3 = await waitForBackgroundTasks({ ids: [...registry3.keys()], get: (id) => registry3.get(id), policy: POLICY, now: () => now3, sleep: async (ms) => { now3 += ms; } });
    const turn3 = backgroundResultsTurn(waited3.finished, waited3.stillRunning, POLICY.resultChars);
    const record3 = { seed: 3, head: 'shipped:src/worker/capsule-background-wait.ts', command, live: liveBackgroundTasks([...registry3.values()]).map((t) => t.id),
      finished: waited3.finished.map((t) => [t.id, t.state]), stillRunning: waited3.stillRunning.map((t) => t.id), turn: turn3 };
    ctx.recorder.event('fleet.child-harness-bg-wait', record3);

    const ok = JSON.stringify(record1.finished) === JSON.stringify([['a1', 'done'], ['b1', 'error']]) && record1.stillRunning.length === 0
      && record1.turn.includes('- subagent a1 (search) · done:') && record1.turn.includes('…[clipped]')
      && record2.stillRunning.join() === 'c2' && JSON.stringify(record2.finished) === JSON.stringify([['a2', 'done'], ['b2', 'done']])
      && turn2.includes('- subagent c2 · still running past the wait')
      && JSON.stringify(record3.finished) === JSON.stringify([['a3', 'done']]) && record3.stillRunning.join() === 'b3'
      && turn3.includes('- subagent b3 (long study) · still running past the wait');
    if (!ok) return { ok: false, reason: 'The shipped background-wait behavior diverged from the turn-end contract', diff: JSON.stringify({ record1, record2, record3 }) };

    // Real child-harness turn-end entry point (continueAfterBackgroundSubagents) across concurrent completion orders and seeds.
    const { continueAfterBackgroundSubagents } = await import('../../../cli/agent-cli.js');
    const { HARNESS_POLICY_ENV } = await import('../../../self-implement/harness-policy.js');
    const { buildUserConfig } = await import('../../../user-config.js');
    const head = runGitCommand(import.meta.dir, ['rev-parse', 'HEAD'], { encoding: 'utf-8' }).stdout.trim();
    if (!/^[0-9a-f]{40}$/.test(head)) return { ok: false, reason: 'Missing checkout head', diff: `expected 40-char git head, got ${JSON.stringify(head)}` };
    const policyPath = join(ctx.universeRoot, 'wait.yaml');
    writeFileSync(policyPath, 'drivers:\n  child-harness:\n    background_wait: { poll_ms: 1000, max_wait_min: 0.05, max_rounds: 1, result_chars: 200 }\n');
    const timeout = ctx.seed % 3 === 0;
    const order = ctx.seed % 3 === 2 ? ['check', 'scene'] : ['scene', 'check'];
    const tasks = new Map<string, BackgroundTaskView>([
      ['scene', view('scene', 'running')],
      ['check', view('check', 'running')],
    ]);
    const results: string[][] = [];
    let elapsed = 0;
    const previous = process.env[HARNESS_POLICY_ENV];
    process.env[HARNESS_POLICY_ENV] = 'CHILD_HARNESS_END';
    try {
      await continueAfterBackgroundSubagents(buildUserConfig(join(ctx.universeRoot, 'config.yaml')), false, {
        registry: { list: () => [...tasks.values()], get: (id) => tasks.get(id) },
        sessionId: 'capsule-wait',
        policyPath,
        now: () => elapsed,
        sleep: async (ms) => {
          elapsed += ms;
          const id = order.shift();
          if (id && !(timeout && id === 'check')) {
            tasks.set(id, view(id, 'done', { result: `${id} verified` }));
          }
        },
        runTurn: async (text) => { results.push(text.split('\n').filter((line) => line.startsWith('- subagent '))); },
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
    const expectedElapsed = timeout ? loadBackgroundWaitPolicy(policyPath).maxWaitMs : 2000;
    if (elapsed !== expectedElapsed || JSON.stringify(results) !== JSON.stringify(expected)) {
      return { ok: false, reason: 'Real child-harness turn-end did not wait and hand over concurrent subagents', diff: `After ${elapsed}ms expected ${JSON.stringify(expected)}, got ${JSON.stringify(results)}` };
    }
    return { ok: true };
  },
};

// The legacy pack still names the unnumbered scene; keep both pack entry points on the real wait proof.
export const simWorldScenarios: readonly SimWorldScenario[] = [
  backgroundWaitScenario,
  { ...backgroundWaitScenario, id: 'CHILD-HARNESS-BG-SUBAGENT-WAIT' },
];
