import assert from 'node:assert/strict';
import { createSession } from '../../../session/index.js';
import { resolveUsableLlm } from '../../../llm/usable-llm.js';
import { createDaemonRunTurn, DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import type { AcpTurnContext } from '../../../acp/server.js';

assert.equal(resolveUsableLlm().usable, false, 'the turn must have no connected AI');
const session = createSession();
const run = createDaemonRunTurn(new DaemonSessionHistory(), { tools: 'none', toolCwd: process.env.HOME });
const replies: string[] = [];
const noop = async () => {};
// A malformed external prompt block raises a real TypeError while building the turn.
const turn = { sessionId: session.id, cwd: process.env.HOME, codexArgs: [], userText: 'Hello', promptBlocks: [null],
  isAborted: () => false, push: async (text: string) => { replies.push(text); }, pushWithMeta: noop,
  pushToolCall: noop, pushToolResult: noop, pushSessionUpdate: noop, pushUsage: noop,
  requestApproval: async () => 'allow-once' } as unknown as AcpTurnContext;
let error: unknown;
try { await run(turn); } catch (caught) { error = caught; }
assert.ok(error instanceof TypeError, `expected the original TypeError, got ${String(error)}; replies: ${replies.join(' ')}`);
assert.deepEqual(replies, []);
