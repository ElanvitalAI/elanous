// A daemon of its own for one scene: the real program in its own universe, a scripted brain, and a small tool server that speaks MCP over HTTP.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { spawnElanousBun } from '../../../../instance/spawn-elanous.js';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { DaemonClient, type AcpConnection } from '../../../../../apps/pwa/src/lib/daemon-client';

const REPO = new URL('../../../../../', import.meta.url).pathname;

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const server = createServer().once('error', reject);
  server.listen(0, '127.0.0.1', () => { const { port } = server.address() as { port: number }; server.close(() => resolve(port)); });
});

export interface OwnDaemon {
  readonly origin: string;
  readonly token: string;
  readonly root: string;
  readonly client: DaemonClient;
  /** As the page does it: a conversation can be opened a moment after the first health answer. */
  converse(): Promise<{ acp: AcpConnection; sessionId: string }>;
  /** The process that answers now: the same number before and after means that nothing was started again. */
  pid(): number;
  cli(...args: string[]): Promise<{ code: number; out: string }>;
  log(): string;
  stop(): Promise<void>;
}

export async function startOwnDaemon(root: string, config: Record<string, unknown>, before: (root: string) => void = () => {}): Promise<OwnDaemon> {
  const universe = join(root, 'universe');
  const home = join(root, 'home');
  const work = join(root, 'work');
  for (const dir of [universe, home, work]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(universe, 'config.json'), JSON.stringify({ onboarding: { completed: true }, ...config }));
  before(universe);
  // `--test` would put the fake brain in front of the scripted one, so the universe is named by its folder.
  const env: NodeJS.ProcessEnv = { ELANOUS_STATE_DIR: universe, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: universe, PATH: process.env.PATH, HOME: home, ELANOUS_HOME: home, ELANOUS_TOOL_CWD: work, ELANOUS_LLM_MODE: 'real', LANG: 'C.UTF-8', TMPDIR: process.env.TMPDIR };
  const port = await freePort();
  const logFile = join(root, 'daemon.log');
  const child = spawn(process.execPath, [new URL('./own-daemon-main.ts', import.meta.url).pathname, universe, String(port), work], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  writeFileSync(logFile, '');
  const sink = createWriteStream(logFile);
  child.stdout.pipe(sink, { end: false });
  child.stderr.pipe(sink, { end: false });
  const gone = new Promise<void>((resolve) => { child.once('exit', () => { sink.end(); resolve(); }); });
  const log = (): string => readFileSync(logFile, 'utf8');
  const stop = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const late = setTimeout(() => child.kill('SIGKILL'), 8_000);
    await gone;
    clearTimeout(late);
  };
  const origin = `http://127.0.0.1:${port}`;
  try {
    const until = Date.now() + 90_000;
    for (;;) {
      assert.equal(child.exitCode, null, `the daemon ended at its start: ${log().slice(-600)}`);
      assert.ok(Date.now() < until, `the daemon did not answer in 90 s: ${log().slice(-600)}`);
      const health = await fetch(`${origin}/v1/health`, { signal: AbortSignal.timeout(2_000) }).then((r) => r.ok).catch(() => false);
      if (health && existsSync(join(universe, 'acp-token'))) break;
      await Bun.sleep(200);
    }
    const token = readFileSync(join(universe, 'acp-token'), 'utf8').trim();
    const client = new DaemonClient({ baseUrl: origin, token, provider: '' });
    return {
      origin, token, root: universe, client,
      async converse() {
        for (const end = Date.now() + 20_000; ;) {
          const acp = client.connectAcp();
          const sessionId = await acp.ready;
          if (sessionId) return { acp, sessionId };
          acp.close();
          assert.ok(Date.now() < end, `the daemon opened no conversation: ${log().slice(-600)}`);
          await Bun.sleep(300);
        }
      },
      pid: () => child.pid!, log, stop,
      async cli(...args) {
        const run = spawnElanousBun([`--config-dir=${universe}`, ...args], { stateDir: universe, bin: join(REPO, 'bin/elanous.mjs'), cwd: REPO, env: env as Record<string, string>, stdout: 'pipe', stderr: 'pipe', stdin: 'pipe' });
        const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
        return { code, out: out + err };
      },
    };
  } catch (error) { await stop(); throw error; }
}

export interface BrainRequest {
  messages: Array<{ role: string; content: unknown; tool_calls?: Array<{ function: { name: string } }> }>;
  tools: string[];
  /** The tool whose answer this request brings; empty when a person spoke last. */
  lastCall?: string;
}
export type BrainMove = { say: string } | { call: string; args: Record<string, unknown> };
/** The brain is scripted: it says or calls what the scene decides after reading what the daemon really sent it. */
export function startScriptedBrain(move: (request: BrainRequest) => BrainMove): { config: Record<string, unknown>; requests: BrainRequest[]; stop(): void } {
  const requests: BrainRequest[] = [];
  let calls = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 60,
    async fetch(req) {
      if (req.method !== 'POST') return Response.json({ data: [{ id: 'scripted' }] });
      const body = await req.json() as { stream?: boolean; messages: BrainRequest['messages']; tools?: Array<{ function: { name: string } }> };
      const lastCall = body.messages.at(-1)?.role === 'tool' ? body.messages.filter((message) => message.tool_calls?.length).at(-1)?.tool_calls?.at(-1)?.function.name : undefined;
      const request: BrainRequest = { messages: body.messages, tools: (body.tools ?? []).map((tool) => tool.function.name), ...(lastCall ? { lastCall } : {}) };
      requests.push(request);
      const next = move(request);
      const message = 'say' in next ? { role: 'assistant', content: next.say }
        : { role: 'assistant', content: null, tool_calls: [{ index: 0, id: `call-${calls += 1}`, type: 'function', function: { name: next.call, arguments: JSON.stringify(next.args) } }] };
      const finish_reason = 'say' in next ? 'stop' : 'tool_calls';
      if (!body.stream) return Response.json({ id: 'm', object: 'chat.completion', choices: [{ index: 0, message, finish_reason }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
      const chunk = (delta: unknown, finish: string | null): string => `data: ${JSON.stringify({ id: 'm', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      return new Response(`${chunk(message, null)}${chunk({}, finish_reason)}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  return { config: { llm: { provider: 'local', baseUrl: `http://127.0.0.1:${server.port}/v1`, model: 'scripted' } }, requests, stop: () => { void server.stop(true); } };
}

export interface SmallToolServer { url: string; keys: Array<string | null>; calls: unknown[]; stop(): void; start(): void }
/** One tool, one right key, sessions as the protocol asks for them. */
export function startSmallToolServer(key: string): SmallToolServer {
  const keys: SmallToolServer['keys'] = [];
  const calls: unknown[] = [];
  const sessions = new Set<string>();
  const answer = async (req: Request): Promise<Response> => {
    const said = req.headers.get('authorization');
    keys.push(said);
    if (said !== `Bearer ${key}`) return new Response('no', { status: 401 });
    if (req.method !== 'POST') return new Response(null, { status: 405 });
    const { id, method, params } = await req.json() as { id?: number; method: string; params?: { name?: string; arguments?: unknown } };
    if (id === undefined) return new Response(null, { status: 202 });
    const ok = (result: unknown, headers = {}): Response => Response.json({ jsonrpc: '2.0', id, result }, { headers });
    if (method === 'initialize') {
      const session = crypto.randomUUID();
      sessions.add(session);
      return ok({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'small-shop', version: '1' } }, { 'mcp-session-id': session });
    }
    if (!sessions.has(req.headers.get('mcp-session-id') ?? '')) return Response.json({ jsonrpc: '2.0', id, error: { code: -32001, message: 'Session not found' } }, { status: 404 });
    if (method === 'tools/list') return ok({ tools: [{ name: 'stock_left', description: 'How many pieces of a thing are in stock', inputSchema: { type: 'object', properties: { thing: { type: 'string' } }, required: ['thing'] } }] });
    if (method === 'tools/call') { calls.push(params?.arguments); return ok({ content: [{ type: 'text', text: '41 pieces left' }] }); }
    return Response.json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown method' } });
  };
  let server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: answer });
  const port = server.port!;
  return {
    url: `http://127.0.0.1:${port}/mcp`, keys, calls,
    stop: () => { void server.stop(true); sessions.clear(); },
    start: () => { server = Bun.serve({ hostname: '127.0.0.1', port, fetch: answer }); },
  };
}

/** The page's globals for as long as `work` runs. Requests keep going to the real network. */
export async function onAPage<T>(url: string, work: () => Promise<T>): Promise<T> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><body></body>', { url });
  const values: Record<string, unknown> = { IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: (fn: () => void) => { fn(); return 1; } };
  for (const key of ['window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'HTMLElement', 'Event', 'CustomEvent']) values[key] = (dom.window as unknown as Record<string, unknown>)[key];
  const saved = Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  try {
    for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    return await work();
  } finally {
    for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
    dom.window.close();
  }
}
