import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACP_BACKENDS } from '../../../acp/backend-registry.js';
import { makeAcpReviewLLM } from '../../../agent-substrate/acp-reviewer.js';
import { withPlacedBrainAccount } from '../../../agent-substrate/review-brain-placement.js';
import type { SimWorldScenario } from '../types.js';

// Fake Claude login and stdio ACP device. An explicit config dir selects a
// different login namespace, as on the affected HQ macOS host.
const peerSource = String.raw`
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const signedIn = () => process.env.HOME === process.cwd()
  && process.env.CLAUDE_CONFIG_DIR === undefined
  && existsSync(join(process.cwd(), 'native-login'));
const send = frame => console.log(JSON.stringify({ jsonrpc: '2.0', ...frame }));

if (process.argv[2] === '-p') {
  if (!signedIn()) process.exit(1);
  console.log('CLI login works');
  process.exit(0);
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: {},
      authMethods: [{ id: 'claude-login', name: 'Claude Login' }] } });
  } else if (method === 'session/new') {
    if (signedIn()) {
      appendFileSync('sessions', 'opened\n');
      send({ id, result: { sessionId: 'hq-review' } });
    } else {
      appendFileSync('sessions', 'Authentication required\n');
      send({ id, error: { code: -32000, message: 'Authentication required' } });
    }
  } else if (method === 'session/prompt') {
    send({ method: 'session/update', params: { sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Review complete' } } } });
    send({ id, result: { stopReason: 'end_turn' } });
  }
}
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLAUDE-ACP-AUTH-REQUIRED',
  title: 'Three HQ Claude ACP reviews use the native login',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'hq-home');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'native-login'), '');
    const sessions = join(home, 'sessions');
    appendFileSync(sessions, '');
    const peer = join(home, 'claude-agent-acp.ts');
    writeFileSync(peer, peerSource);

    const cli = Bun.spawnSync([process.execPath, peer, '-p'], { cwd: home, env: { HOME: home } });
    if (cli.exitCode !== 0 || cli.stdout.toString().trim() !== 'CLI login works') {
      return { ok: false, diff: 'Fake Claude CLI did not find its native login' };
    }

    const backend = ACP_BACKENDS.claude!;
    const saved = { command: backend.command, args: backend.args, HOME: process.env.HOME,
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
    const reviews: string[] = [];
    try {
      backend.command = process.execPath;
      backend.args = [peer];
      process.env.HOME = home;
      // Reproduce an inherited explicit path to the default directory.
      process.env.CLAUDE_CONFIG_DIR = join(home, '.claude');
      const review = makeAcpReviewLLM({ backend: 'claude', cwd: home, timeoutMs: 5_000 });
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          reviews.push(await withPlacedBrainAccount({ reviewer: 'claude-acp', account: 'default' },
            () => review('Review this synthetic change.')));
        } catch (error) {
          reviews.push(String(error));
        }
      }
    } finally {
      backend.command = saved.command;
      backend.args = saved.args;
      for (const key of ['HOME', 'CLAUDE_CONFIG_DIR'] as const) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }

    const events = readFileSync(sessions, 'utf8').trim().split('\n');
    const completed = reviews.filter(result => result === 'Review complete').length;
    const authErrors = events.filter(event => event === 'Authentication required').length;
    ctx.recorder.event('claude-acp.hq-reviews', { reviews, events, authErrors });
    ctx.recorder.event('simkit.metric', { tasks: 3, completed });
    if (completed !== 3 || authErrors !== 0 || events.join(',') !== 'opened,opened,opened') {
      return { ok: false, diff: `Expected 3 successful reviews and 0 auth errors; got ${completed} successes, ${authErrors} auth errors (${events.join(', ')})` };
    }
    return { ok: true };
  },
}];
