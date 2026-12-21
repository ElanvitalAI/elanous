import { join } from 'node:path';
import { sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

// Keep capsule identity and the registry in a fresh process for each engine.
async function observe(root: string, late: boolean) {
  const { AgentRegistry } = await import('../../../agent/registry.js');
  const { continueAfterBackgroundSubagents } = await import('../../../cli/agent-cli.js');
  const { HARNESS_POLICY_ENV } = await import('../../../self-implement/harness-policy.js');
  const { buildUserConfig } = await import('../../../user-config.js');
  const { loadBackgroundWaitPolicy } = await import('../../../worker/capsule-background-wait.js');
  const { workerFleetPolicyPath } = await import('../../../worker/fleet.js');
  process.env[HARNESS_POLICY_ENV] = 'CHILD_HARNESS_END';
  const policy = loadBackgroundWaitPolicy(workerFleetPolicyPath());
  const registry = new AgentRegistry();
  const sessionId = late ? 'late' : 'timely';
  const events: string[] = [];
  const ids = ['first', 'last'];
  const finish = ids.map(id => {
    const task = registry.register({ name: id, systemPrompt: '' }, 'probe', { id });
    task.parentSessionId = sessionId;
    task.background = true;
    const result = Promise.withResolvers<string>();
    const running = registry.runManaged(id, () => result.promise);
    events.push('start-' + id);
    return async () => {
      result.resolve('output-' + id);
      await running;
      events.push('finish-' + id);
    };
  });

  let clock = 0;
  const turns: string[] = [];
  await continueAfterBackgroundSubagents(buildUserConfig(join(root, 'config.yaml')), false, {
    registry, sessionId, now: () => clock,
    sleep: async ms => {
      clock += late ? policy.maxWaitMs : ms;
      const next = late && finish.length === 1 ? undefined : finish.shift();
      if (next) await next();
    },
    runTurn: async text => {
      events.push('turn');
      turns.push(text);
    },
  });

  // Snapshot before releasing outstanding work. Later completion cannot repair an early return.
  const pending = ids.filter(id => registry.get(id)?.state !== 'done');
  const received = ids.filter(id => turns.some(text => text.includes(`subagent ${id} · done: output-${id}`)));
  const status = pending.length ? 'early' : received.length === ids.length ? 'collected' : 'missing';
  events.push('return');
  for (const release of finish) await release();
  return { status, pending, received, events, turns };
}

if (import.meta.main) {
  const root = process.argv[2]!;
  console.log(JSON.stringify([await observe(root, false), await observe(root, true)]));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-BG-SUBAGENT-WAIT-RECEIPT',
  title: 'A capsule collects both results or records an early return before the last finish',
  async run(ctx) {
    const child = Bun.spawn([process.execPath, import.meta.path, ctx.universeRoot], {
      env: { ...sceneChildTestEnv(), ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [out, err, exit] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    if (exit !== 0) throw new Error(`Receipt probe exited ${exit}: ${err}`);
    const [timely, late] = JSON.parse(out) as [Receipt, Receipt];
    ctx.recorder.event('fleet.background-wait', { timely, late });
    if (timely.status !== 'collected' ||
        timely.events.join() !== 'start-first,start-last,finish-first,finish-last,turn,return' ||
        late.status !== 'early' || late.pending.join() !== 'last' || late.received.join() !== 'first' ||
        !late.turns.some(text => text.includes('subagent last · still running')) ||
        late.events.slice(-2).join() !== 'return,finish-last') {
      return { ok: false, diff: `Expected collected then early, observed ${out}` };
    }
    return { ok: true };
  },
}];

type Receipt = Awaited<ReturnType<typeof observe>>;
