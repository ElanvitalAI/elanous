import { join } from 'node:path';
import { sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

// Separate processes so the restart cannot read the first registry or a cached session.
async function capsule(root: string, phase: string) {
  const { AgentRegistry } = await import('../../../agent/registry.js');
  const { continueAfterBackgroundSubagents } = await import('../../../cli/agent-cli.js');
  const { HARNESS_POLICY_ENV } = await import('../../../self-implement/harness-policy.js');
  const { adoptSession, appendMessage, loadSession } = await import('../../../session/index.js');
  const { buildUserConfig } = await import('../../../user-config.js');
  process.env[HARNESS_POLICY_ENV] = 'CHILD_HARNESS_END';
  const registry = new AgentRegistry();
  const sessionId = 'capsule-wait';
  const sessions = join(root, 'sessions');
  let release: (() => void) | undefined;
  let running: Promise<string> | undefined;
  if (phase === 'start') {
    adoptSession(sessionId, {}, sessions);
    const task = registry.register({ name: 'probe', systemPrompt: '' }, 'collect receipt', { id: 'child-1' });
    task.parentSessionId = sessionId;
    task.background = true;
    running = registry.runManaged(task.id, () => new Promise<string>(resolve => {
      release = () => resolve('receipt-123');
    }));
  }

  let clock = 0;
  const events: string[] = [];
  await continueAfterBackgroundSubagents(buildUserConfig(join(root, 'config.yaml')), false, {
    registry, sessionId, now: () => clock,
    sleep: async ms => {
      events.push('poll-' + registry.get('child-1')?.state);
      clock += ms;
      release?.();
      await running;
    },
    runTurn: async content => {
      events.push('turn-' + registry.get('child-1')?.state);
      appendMessage(sessionId, { role: 'user', content, ts: new Date(clock).toISOString() }, sessions);
    },
  });
  const messages = loadSession(sessionId, sessions)?.messages;
  return {
    events, states: registry.list().map(task => task.state),
    turns: messages?.length,
    receipts: messages?.flatMap(message => message.content.match(/subagent child-1 · done: receipt-123/g) ?? []).length,
  };
}

if (import.meta.main) console.log(JSON.stringify(await capsule(process.argv[2]!, process.argv[3]!)));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CHILD-HARNESS-BG-SUBAGENT-WAIT-2-PROOF',
  title: 'A capsule drains its background child before exit and retains one receipt across restart',
  async run(ctx) {
    for (const [phase, expected] of [
      ['start', { events: ['poll-running', 'turn-done'], states: ['done'], turns: 1, receipts: 1 }],
      ['restart', { events: [], states: [], turns: 1, receipts: 1 }],
    ] as const) {
      const proc = Bun.spawn([process.execPath, import.meta.path, ctx.universeRoot, phase], {
        env: { ...sceneChildTestEnv(), ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, stdout: 'pipe', stderr: 'pipe',
      });
      const [out, err, exit] = await Promise.all([
        new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
      ]);
      if (exit !== 0) throw new Error(`capsule ${phase} exited ${exit}: ${err}`);
      const actual = JSON.parse(out);
      ctx.recorder.event('capsule.' + phase, actual);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        return { ok: false, diff: `${phase} expected ${JSON.stringify(expected)}, observed ${out}` };
      }
    }
    return { ok: true };
  },
}];
