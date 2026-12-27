import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toolPermissionOptions } from '../acp/approval-options.js';
import { acpApprovalGatedDispatch } from '../acp/core-turn-bridge.js';
import { INPUT_SOURCE_META_KEY } from '../acp/input-source-meta.js';
import type { AcpApprovalDecision } from '../acp/server.js';
import { createAcpSessionApprovalPolicy } from '../acp/tool-approval.js';
import { toolSurface } from '../boot/daemon-tools/index.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { registerMcpClients } from '../nexus/boot/register-mcp-clients.js';
import { _resetToolRuntimeRegistryForTest } from '../tool-runtime/registry.js';
import { withMcpCallApproval } from './call-approval.js';
import { mcpToolAsksEveryTime } from './tool-asks.js';

const TOOLS = [
  { name: 'send_order', description: 'Send an order to the flower shop' },
  { name: 'say_hello', description: 'Says hello' },
  { name: 'read_shelf', description: 'Lists what is on the shelf' },
  { name: 'delete_flower', description: 'Takes a flower off the shelf for good' },
];

let dir: string;
let ran: string[];
let close: () => Promise<void>;
const listed = (): string[] => JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).mcp.servers[0].authorizedTools;

/** The service starts: it reads the settings file and connects the shop. */
async function start(): Promise<void> {
  const servers = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).mcp.servers;
  const handle = await registerMcpClients({ servers, logger: { info() {}, warn() {} }, createClient: () => ({
    async start() {}, async listTools() { return TOOLS; }, async dispose() {},
    async callTool(name: string) { ran.push(name); return { content: [{ type: 'text', text: `ran:${name}` }] }; },
  }) as never });
  close = () => handle.shutdown();
}

/** One conversation: `answers` are what the person presses, in order; `asked` is what the windows showed. */
function chat(answers: AcpApprovalDecision[], source?: string) {
  const asked: Array<{ tool: string; buttons: string[] }> = [];
  const policy = createAcpSessionApprovalPolicy();
  const refused = new Set<string>();
  const requestApproval = async (req: { toolCallId: string; toolName: string; mcpAsk?: { every: boolean } }) => {
    asked.push({ tool: req.toolName, buttons: toolPermissionOptions(req.toolCallId, req.toolName, 'en', req.mcpAsk?.every).map((o) => o.kind) });
    return answers.shift()!;
  };
  const surface = toolSurface('chat');
  const call = acpApprovalGatedDispatch({
    sessionId: 's', isAborted: () => false, requestApproval,
    ...(source ? { promptMeta: { [INPUT_SOURCE_META_KEY]: { kind: source } } } : {}),
    approveTool: (req: never) => policy.resolve('s', req, requestApproval as never, refused),
  } as never, async (name, args) => surface.dispatch(name, args, { cwd: process.cwd(), signal: new AbortController().signal } as never), new AbortController().signal);
  return { asked, call: (tool: string) => call(`shop__${tool}`, {}, { callId: crypto.randomUUID() } as never) };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tool-asks-'));
  setElanousConfigDir(dir);
  ran = [];
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ keep: 'me', mcp: { servers: [
    { id: 'shop', transport: 'stdio', command: [process.execPath], authorizedTools: ['read_shelf', 'delete_flower'] },
  ] } }));
  await start();
});
afterEach(async () => {
  await close();
  _resetToolRuntimeRegistryForTest();
  resetElanousConfigDir();
  rmSync(dir, { recursive: true, force: true });
});

describe('MCP-TOOL-ASKS-IN-CHAT', () => {
  test('a tool nobody allowed asks, runs once after a yes, and asks again', async () => {
    const { asked, call } = chat(['allow-once', 'deny-once']);
    expect(await call('say_hello')).toMatchObject({ output: 'ran:say_hello' });
    expect(await call('say_hello')).toMatchObject({ code: 'approval-denied' });
    expect(asked).toEqual(Array(2).fill({ tool: 'shop__say_hello', buttons: ['allow_once', 'allow_always', 'reject_once'] }));
    expect(ran).toEqual(['say_hello']);
    expect(listed()).toEqual(['read_shelf', 'delete_flower']);
  });

  test('«always» is kept for that tool only: no question in a new conversation after a restart', async () => {
    await chat(['allow-always']).call('say_hello');
    expect(listed()).toEqual(['read_shelf', 'delete_flower', 'say_hello']);
    expect(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).keep).toBe('me');
    await close();
    _resetToolRuntimeRegistryForTest();
    await start();
    const { asked, call } = chat([]);
    await call('say_hello');
    expect(asked).toEqual([]);
    expect(ran).toEqual(['say_hello', 'say_hello']);
  });

  test('spending and deleting ask every time, without «always», also when the tool is on the list', async () => {
    const { asked, call } = chat(['allow-once', 'allow-always', 'allow-once', 'deny-once']);
    for (const tool of ['delete_flower', 'delete_flower', 'send_order', 'send_order']) await call(tool);
    expect(asked.map((a) => a.buttons)).toEqual(Array(4).fill(['allow_once', 'reject_once']));
    expect(ran).toEqual(['delete_flower', 'delete_flower', 'send_order']);
    expect(listed()).toEqual(['read_shelf', 'delete_flower']);
  });

  test('a tool already on the list runs without a question', async () => {
    const { asked, call } = chat([]);
    expect(await call('read_shelf')).toMatchObject({ output: 'ran:read_shelf' });
    expect(asked).toEqual([]);
  });

  test('work nobody sits in front of keeps the refusal', async () => {
    const { asked, call } = chat([], 'scheduled');
    expect(await call('say_hello')).toMatchObject({ classification: 'mcp-authorization-denied' });
    expect([asked, ran]).toEqual([[], []]);
  });

  test('a conversation that cannot ask (phone, terminal) does not delete on the word of the list, and says why', async () => {
    const surface = toolSurface('chat');
    const call = (tool: string) => surface.dispatch(`shop__${tool}`, {}, { cwd: process.cwd(), signal: new AbortController().signal } as never);
    expect(await call('delete_flower')).toMatchObject({ classification: 'mcp-authorization-denied', output: expect.stringContaining('no window to ask in') });
    expect(await call('say_hello')).toMatchObject({ classification: 'mcp-authorization-denied' });
    await call('read_shelf');
    expect(ran).toEqual(['read_shelf']);
    // Nobody could be asked in scheduled work: the list decides, as before.
    await chat([], 'scheduled').call('delete_flower');
    expect(ran).toEqual(['read_shelf', 'delete_flower']);
  });

  test('a yes covers that one call: a helper started inside it does not delete with it', async () => {
    const surface = toolSurface('chat');
    const inner = () => surface.dispatch('shop__delete_flower', {}, { cwd: process.cwd(), signal: new AbortController().signal } as never);
    const answers = await withMcpCallApproval('shop.delete_flower', 'one', async () => [await inner(), await inner()]);
    expect(answers[1]).toMatchObject({ classification: 'mcp-authorization-denied' });
    await withMcpCallApproval('shop.say_hello', 'two', inner);
    expect(ran).toEqual(['delete_flower']);
  });

  test('a server can add the question about its tool, never take it away', () => {
    const every = (name: string, more = {}) => mcpToolAsksEveryTime({ name, ...more });
    expect(every('tidy', { annotations: { destructiveHint: true } })).toBe(true);
    expect(every('tidy', { description: 'Costs credits.' })).toBe(true);
    expect(every('deleteFile', { annotations: { readOnlyHint: true, destructiveHint: false } })).toBe(true);
    expect(every('get_order')).toBe(false);
    expect(every('say_hello')).toBe(false);
  });
});
