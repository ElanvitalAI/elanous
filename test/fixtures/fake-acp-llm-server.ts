// Fake ACP server for the ACP-as-LLM adapter (ACP-NATIVE-LLM). Frames are shaped
// after real captures on 2026-12-03 (agy 1.5.20 · claude-agent-acp 0.81.2).
// Behaviour is chosen per prompt by a marker in the prompt text, so one warm
// process can serve several scenes; process-level faults come from env:
//   FAKE_ACP_LLM_AUTH=1   session/new fails with the gcp1 claude 401 wording (12-03)
//   FAKE_ACP_LLM_HANG=1   initialize is never answered
//   FAKE_ACP_LLM_STATE=<dir>  scratch dir for «die once» bookkeeping and persisted sessions (resume/load across processes)
//   FAKE_ACP_LLM_SERVER_SUFFIX=<hex>  agy labels our MCP server `<name>_<hex>` (its rename on a name clash)
//   FAKE_ACP_LLM_MCP_CALL_SHAPE=agy-1.5.27  agy names an MCP call structurally (captured minim5 12-09): name call_mcp_tool ·
//                               title «MCP Tool <tool>» · rawInput/args {Arguments, ServerName, ToolName}
//   FAKE_ACP_LLM_LOAD_ONLY=1  omit session/resume from the synthetic agy capabilities
//   FAKE_ACP_LLM_FLAVOR=claude  initialize like claude-agent-acp 0.81.2 (mcp http · fork · steering · goal); default = agy 1.5.20
//                               and, like claude-agent-acp 0.114 / Claude Code 2.1.333 (captured 12-04), read the session's MCP
//                               tool list (initialize → tools/list) before answering session/new · session/resume
//   FAKE_ACP_LLM_MCP_DROP=<n>   claude flavor: the first n session opens skip that read — as Claude Code does when our bridge
//                               misses its ~1 s connect bound — and the session's tool calls fail «No such tool available»
//                               agy 1.5.25 reads the list while the session opens too (captured 12-25) and drops a server that is
//                               late in silence: the model then goes for its own run_command (MARK:own-shell)
//   FAKE_ACP_LLM_MCP_NO_HTTP=1  http servers are ignored in silence (an agy that does not take them)
//   FAKE_ACP_LLM_REJECT_MCP=1   session/new|resume|load rejects non-empty mcpServers (-32602 mcpServers not supported)
//   FAKE_ACP_LLM_MCP_FAIL=<http-read|http-write|stdio-read|stdio-write>  inject read/write failure on the MCP transport during tools/call
// Session-level scene: a system prompt carrying `MARK:hang-open` leaves session/new unanswered, and a prompt on
// such a session leaves `slow-open-prompted` in FAKE_ACP_LLM_STATE (ACP-ABORT-HONOR: an abort while the session opens).
// PR 2 scenes (ACP-LLM-PR2): MARK:mcp (the agent calls the session's MCP tools: get_weather, then get_time),
// MARK:attach (echo the prompt block kinds), MARK:late-cancel (late chunk after cancel), MARK:steer (wait for `_session/steering`), MARK:goal (echo the session goal).
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { sessions, persist, restore, type FakeSession, type McpEntry } from './fake-acp-llm-sessions';
import { mcpRequest, stdioClients } from './fake-acp-llm-mcp-transport';
import { join } from 'node:path';

const CLAUDE = process.env.FAKE_ACP_LLM_FLAVOR === 'claude';
const STATE = process.env.FAKE_ACP_LLM_STATE;

const out = (frame: unknown): void => { process.stdout.write(`${JSON.stringify(frame)}\n`); };
const upd = (sessionId: string, update: Record<string, unknown>): void => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } });
const text = (sessionId: string, t: string): void => upd(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } });
const answer = (id: unknown, result: unknown): void => out({ jsonrpc: '2.0', id, result });
const fail = (id: unknown, code: number, message: string): void => out({ jsonrpc: '2.0', id, error: { code, message } });

let sessionSeq = 0;
let mcpDrops = Number(process.env.FAKE_ACP_LLM_MCP_DROP ?? 0);
/** claude flavor: connect to the session's MCP servers while the session opens (Claude Code 2.1.333). False = started without them. */
/** Resolves the tool names read at open (claude reads them once and never again: listChanged is false), [] when not read. */
async function attachMcp(entries: McpEntry[]): Promise<string[] | false> {
  if (!entries.length) return [];
  if (process.env.FAKE_ACP_LLM_MCP_NO_HTTP === '1' && entries.some((e) => e.url)) return false;
  if (mcpDrops > 0) { mcpDrops--; return false; }
  const names: string[] = [];
  for (const entry of entries) {
    await mcpRequest(entry, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fake', version: '1' } });
    const listed = await mcpRequest(entry, 'tools/list', {}) as { result?: { tools?: Array<{ name: string }> } };
    names.push(...(listed.result?.tools ?? []).map((t) => t.name));
  }
  return names;
}

async function mcpTool(sid: string, s: FakeSession, name: string, args: Record<string, unknown>): Promise<string> {
  const entry = s.mcp[0]!;
  const toolCallId = `call_${name}_${s.prompts}`;
  if (s.noMcp) {
    // What claude sends when the session started without our server: the bare name, then a failed update.
    upd(sid, { sessionUpdate: 'tool_call', toolCallId, name, status: 'pending', kind: 'other', title: name });
    upd(sid, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: `<tool_use_error>Error: No such tool available: ${name}</tool_use_error>` });
    return `NO TOOL ${name}`;
  }
  // FAKE_ACP_LLM_SERVER_SUFFIX: agy 1.5.22 renames a server whose name a continued session already holds (gcp3 12-03: `mcp_elanous_b5d263fa_MsgList`).
  const shown = process.env.FAKE_ACP_LLM_SERVER_SUFFIX ? `${entry.name}_${process.env.FAKE_ACP_LLM_SERVER_SUFFIX}` : entry.name;
  const structured = !CLAUDE && process.env.FAKE_ACP_LLM_MCP_CALL_SHAPE === 'agy-1.5.27';
  const call = { Arguments: args, ServerName: shown, ToolName: name };
  const label = CLAUDE ? { title: `mcp__${entry.name}__${name}`, _meta: { claudeCode: { toolName: `mcp__${entry.name}__${name}` } } }
    : structured ? { title: `MCP Tool ${name}`, name: 'call_mcp_tool', args: call, rawInput: call } : { title: `Run mcp_${shown}_${name}` };
  upd(sid, { sessionUpdate: 'tool_call', toolCallId, status: 'pending', kind: structured ? 'execute' : 'other', ...label });
  if (!CLAUDE) {
    // agy asks before running an MCP tool.
    const verdict = await ask('session/request_permission', {
      sessionId: sid, toolCall: structured
        ? { sessionUpdate: 'tool_call', toolCallId, name: 'call_mcp_tool', args: call, status: 'pending', kind: 'execute', title: label.title, rawInput: call }
        : { toolCallId, status: 'pending', kind: 'other', title: label.title, rawInput: { ...args, toolSummary: 'x' } },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
    }) as { outcome?: { optionId?: string } };
    if (verdict.outcome?.optionId !== 'allow') { upd(sid, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' }); return 'DENIED'; }
  }
  await mcpRequest(entry, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fake', version: '1' } });
  const listed = await mcpRequest(entry, 'tools/list', {}) as { result?: { tools?: Array<{ name: string }> } };
  if (!listed.result?.tools?.some((t) => t.name === name)) return `NO TOOL ${name}`;
  const failMode = process.env.FAKE_ACP_LLM_MCP_FAIL;
  if (failMode === 'http-read' && entry.url) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json', ...(Object.fromEntries((entry.headers ?? []).map((h) => [h.name, h.value]))) };
    const bad = await fetch(entry.url, { method: 'POST', headers, body: '{"jsonrpc":"2.0",truncated' });
    const parsed = await bad.json() as { error?: { code?: number; message?: string } };
    throw new Error(`http transport read failed: ${parsed.error?.code ?? bad.status} ${parsed.error?.message ?? ''}`);
  }
  if (failMode === 'http-write' && entry.url) {
    const ac = new AbortController();
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json', ...(Object.fromEntries((entry.headers ?? []).map((h) => [h.name, h.value]))) };
    setTimeout(() => ac.abort(new Error('http socket write abort')), 20);
    await fetch(entry.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } }), signal: ac.signal });
    throw new Error('http transport write failed: unexpected completion');
  }
  if (failMode === 'stdio-read' && !entry.url) {
    const key = `${entry.command} ${(entry.args ?? []).join(' ')} ${JSON.stringify(entry.env)}`;
    const c = stdioClients.get(key)!;
    const errLine = await new Promise<{ error?: { code?: number; message?: string } }>((resolve) => {
      const onData = (d: Buffer): void => {
        const line = d.toString('utf8').split('\n').find((l) => l.includes('-32700'));
        if (line) { c.child.stdout.off('data', onData); resolve(JSON.parse(line) as { error?: { code?: number; message?: string } }); }
      };
      c.child.stdout.on('data', onData);
      c.child.stdin.write('{"jsonrpc":"2.0",broken\n');
    });
    throw new Error(`stdio transport read failed: ${errLine.error?.code} ${errLine.error?.message}`);
  }
  if (failMode === 'stdio-write' && !entry.url) {
    const key = `${entry.command} ${(entry.args ?? []).join(' ')} ${JSON.stringify(entry.env)}`;
    const c = stdioClients.get(key)!;
    c.child.stdin.destroy();
    const ok = c.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++c.seq, method: 'tools/call', params: { name, arguments: args } })}\n`);
    throw new Error(`stdio transport write failed: writable=${ok}`);
  }
  const r = await mcpRequest(entry, 'tools/call', { name, arguments: args }) as { result?: { content?: Array<{ text?: string }>; isError?: boolean } };
  upd(sid, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', ...label });
  return `${r.result?.isError ? 'ERR:' : ''}${r.result?.content?.map((c) => c.text).join('') ?? ''}`;
}
const waiting = new Map<string, (result: unknown) => void>();
let askSeq = 0;
const ask = (method: string, params: unknown): Promise<unknown> => new Promise((resolve) => {
  const id = `srv-${++askSeq}`;
  waiting.set(id, resolve);
  out({ jsonrpc: '2.0', id, method, params });
});
const USAGE = { inputTokens: 21654, outputTokens: 29, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 27, totalTokens: 21683 };
const end = (id: unknown, stopReason = 'end_turn'): void => answer(id, { stopReason, usage: USAGE });
let lateFor: string | null = null;
/** MARK:late-cancel bookkeeping the test reads (FAKE_ACP_LLM_STATE): proves cancel arrived and the late chunk was sent. */
const mark = (name: string): void => { if (STATE) writeFileSync(join(STATE, name), String(Date.now())); };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function prompt(id: unknown, params: { sessionId: string; prompt: Array<Record<string, unknown>> }): Promise<void> {
  const sid = params.sessionId;
  // The late chunk of a cancelled MARK:late-cancel turn lands while the NEXT prompt is in flight (worst case for a leak).
  if (lateFor) { text(lateFor, 'LATE-LEAK'); mark('late-sent'); lateFor = null; }
  const s = sessions.get(sid)!;
  if (JSON.stringify(s.meta).includes('MARK:hang-open')) mark('slow-open-prompted');
  if (s.how === 'forked-unresumed') return fail(id, -32603, 'Internal error');
  s.prompts++;
  const text0 = params.prompt.filter((b) => b.type === 'text').map((b) => String(b.text)).join('\n');
  s.history.push(text0);
  persist(sid, s);
  // A follow-up prompt in the same session (re-ask) keeps the scene of the first one.
  s.first ??= text0;
  const body = s.prompts > 1 ? `${s.first}\n${text0}` : text0;
  upd(sid, { sessionUpdate: 'usage_update', used: 0, size: 1048576 });
  if (text0.includes('MARK:attach-wire')) {
    text(sid, JSON.stringify(params.prompt));
    return end(id);
  }
  if (text0.includes('MARK:attach')) {
    text(sid, JSON.stringify({ text: text0, blocks: params.prompt.map((b) => (b.type === 'resource' ? `resource:${(b.resource as { mimeType: string }).mimeType}` : b.type === 'text' ? 'text' : `${b.type}:${b.mimeType}`)) }));
    return end(id);
  }
  if (text0.includes('MARK:goal')) { text(sid, `goal=${s.goal ?? 'none'}`); return end(id); }
  if (text0.includes('MARK:effort')) { text(sid, `effort=${s.effort ?? 'none'}`); return end(id); }
  // MARK:late-cancel (agy 1.5.25 · mshq test universe 12-06): a cancelled turn ends `cancelled`, then agy still sends a chunk
  // for that session («session update … with no pending turn — dropping»). The next call must not see it.
  if (text0.includes('MARK:late-cancel')) {
    text(sid, 'partial ');
    const cancelled = await new Promise<boolean>((resolve) => { s.cancel = () => resolve(true); setTimeout(() => resolve(false), 3_000); });
    delete s.cancel;
    if (cancelled) { mark('cancel-received'); lateFor = sid; }
    end(id, 'cancelled');
    return;
  }
  // MARK:no-end: some text, and then nothing (the stop reason never comes).
  if (text0.includes('MARK:no-end')) { text(sid, 'half an answer'); return; }
  if (text0.includes('MARK:steer')) {
    const steered = await new Promise<string | null>((resolve) => { s.steer = resolve; setTimeout(() => resolve(null), 3_000); });
    delete s.steer;
    text(sid, steered === null ? 'no steer' : `steered: ${steered}`);
    return end(id);
  }
  if (body.includes('MARK:echo')) {
    text(sid, JSON.stringify({ pid: process.pid, session: sid, meta: s.meta, model: s.model, prompt: body, last: text0, how: s.how, turns: s.history.length, mcp: s.mcp.length, forkedFrom: s.forkedFrom ?? null }));
    return end(id);
  }
  if (body.includes('MARK:relay-shell')) {
    if (s.prompts === 1) {
      text(sid, 'I will inspect the task.');
      return end(id);
    }
    if (!text0.includes('You must call one of your tools now.')) return end(id);
    try {
      const result = await mcpTool(sid, s, 'RunShell', { command: process.env.FAKE_ACP_LLM_RELAY_COMMAND ?? '' });
      text(sid, result);
      return end(id);
    } catch (err) {
      return fail(id, -32603, (err as Error).message);
    }
  }
  // DIR-ACP-HYDRATE-REOPEN (claude flavor): the model needs update_plan, which is deferred. It uses the tool list its session
  // read at open: present → call it; absent → ToolSearch, then (list still the one read at open) «No such tool».
  if (body.includes('MARK:hydrate')) {
    try {
      if (s.listedTools?.includes('update_plan')) {
        const r = await mcpTool(sid, s, 'update_plan', { plan: [{ step: 'record', status: 'completed' }] });
        text(sid, `plan:${r}`);
        return end(id);
      }
      if (!body.includes('select:UpdatePlan')) {
        await mcpTool(sid, s, 'ToolSearch', { query: 'select:UpdatePlan' });
        if (s.listedTools?.includes('update_plan')) {
          const r = await mcpTool(sid, s, 'update_plan', { plan: [{ step: 'record', status: 'completed' }] });
          text(sid, `plan:${r}`);
          return end(id);
        }
      }
      text(sid, 'NO TOOL update_plan');
      return end(id);
    } catch (err) {
      return fail(id, -32603, (err as Error).message);
    }
  }
  const callMcp = /MARK:call-mcp:([A-Za-z0-9_-]+):(\{[^\n]*\})/.exec(text0);
  if (callMcp) {
    try {
      const toolName = callMcp[1]!;
      const toolArgs = JSON.parse(callMcp[2]!) as Record<string, unknown>;
      const listed = s.listedTools ?? [];
      const r = await mcpTool(sid, s, toolName, toolArgs);
      text(sid, `listed=${JSON.stringify(listed)} call=${r}`);
      return end(id);
    } catch (err) {
      return fail(id, -32603, (err as Error).message);
    }
  }
  if (text0.includes('MARK:mcp')) {
    try {
      const weather = await mcpTool(sid, s, 'get_weather', { city: 'Seoul' });
      const time = await mcpTool(sid, s, 'get_time', { city: 'Seoul' });
      text(sid, `Seoul: ${weather} · ${time}`);
      return end(id);
    } catch (err) {
      upd(sid, { sessionUpdate: 'tool_call_update', toolCallId: `call_err_${s.prompts}`, status: 'failed', rawOutput: String((err as Error).message) });
      return fail(id, -32603, (err as Error).message);
    }
  }
  if (body.includes('MARK:fleet-repair') && s.mcp.length) {
    try {
      if (body.includes('[result of tool call')) { text(sid, 'GOAL-COMPLETE'); return end(id); }
      const boundary = process.env.ELANOUS_HARNESS_BOUNDARY;
      if (!boundary) throw new Error('missing child write boundary');
      const result = await mcpTool(sid, s, 'Write', { file_path: join(boundary, 'answer.txt'), content: 'one two three' });
      if (result.startsWith('ERR:') || result.startsWith('NO TOOL') || result === 'DENIED') throw new Error(result);
      text(sid, 'GOAL-COMPLETE');
      return end(id);
    } catch (error) { return fail(id, -32603, String(error)); }
  }
  if (body.includes('MARK:stream')) {
    if (process.env.FAKE_ACP_LLM_ONESHOT) setTimeout(() => process.exit(0), 100);
    for (const piece of ['one ', 'two ', 'three']) text(sid, piece);
    return end(id);
  }
  if (body.includes('MARK:tool')) {
    if (body.includes('[result of tool call')) text(sid, '{"type":"final","text":"Seoul is sunny, 21C."}');
    else text(sid, '```json\n{"type":"tool_calls","calls":[{"name":"get_weather","arguments":{"city":"Seoul"}}]}\n```');
    return end(id);
  }
  if (body.includes('MARK:perm')) {
    if (s.prompts > 1) { text(sid, 'Answer without tools: 2'); return end(id); }
    upd(sid, { sessionUpdate: 'tool_call', toolCallId: 'call_1', name: 'run_command', status: 'pending', kind: 'execute', title: 'ls', rawInput: { CommandLine: 'ls' } });
    const verdict = await ask('session/request_permission', {
      sessionId: sid,
      toolCall: { toolCallId: 'call_1', name: 'run_command', status: 'pending', kind: 'execute', title: 'ls', rawInput: { CommandLine: 'ls' } },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
    }) as { outcome?: { optionId?: string } };
    const allowed = verdict.outcome?.optionId === 'allow';
    upd(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: allowed ? 'completed' : 'failed', kind: 'execute', title: 'ls' });
    if (allowed) text(sid, 'RAN THE TOOL');
    return end(id); // agy: a refused tool ends the turn with no text
  }
  // Live 12-25: agy went for its own shell, was refused, ended empty; what it is told next decides whether the work goes on.
  if (body.includes('MARK:own-shell')) {
    if (text0.includes('not available')) { text(sid, 'Tools are not available, so I could not do it.'); return end(id); }
    if (s.prompts > Number(/MARK:own-shell(\d)/.exec(body)?.[1] ?? 1)) { text(sid, `did it: ${await mcpTool(sid, s, 'Bash', { command: 'git status' })}`); return end(id); }
    await ask('session/request_permission', { sessionId: sid, toolCall: { toolCallId: `own_${s.prompts}`, name: 'run_command', status: 'pending', kind: 'execute', title: 'git status', rawInput: { CommandLine: 'git status' } },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] });
    return end(id);
  }
  if (body.includes('MARK:quota-reply')) {
    text(sid, '⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription ');
    text(sid, 'to increase your limits. Resets in 2h57m');
    return end(id);
  }
  if (body.includes('MARK:quota')) return fail(id, -32603, 'RESOURCE_EXHAUSTED: You have exhausted your capacity on this model. Your quota will reset after 30s.');
  if (body.includes('MARK:claude-limit')) {
    upd(sid, { sessionUpdate: 'usage_update', used: 2636, size: 1000000, _meta: { '_claude/rateLimit': { status: 'rejected', resetsAt: 1796781600, rateLimitType: 'seven_day', utilization: 1 } } });
    return end(id);
  }
  if (body.includes('MARK:badjson-once')) {
    text(sid, s.prompts > 1 ? '{"type":"final","text":"fixed"}' : 'Sure! Here you go: weather looks fine.');
    return end(id);
  }
  if (body.includes('MARK:badjson')) { text(sid, 'I would rather explain in prose.'); return end(id); }
  if (body.includes('MARK:die-once')) {
    const flag = join(process.env.FAKE_ACP_LLM_STATE ?? '/tmp', 'died-once');
    if (!existsSync(flag)) { writeFileSync(flag, String(process.pid)); process.exit(3); }
    text(sid, `revived pid=${process.pid}`);
    return end(id);
  }
  const sleepMark = /MARK:sleep(\d+)/.exec(text0);
  if (sleepMark) { await sleep(Number(sleepMark[1])); text(sid, `slept pid=${process.pid}`); return end(id); }
  if (body.includes('MARK:slow')) { await sleep(300); text(sid, `slow-done pid=${process.pid}`); return end(id); }
  if (body.includes('MARK:image')) {
    const images = params.prompt.filter((b) => b.type === 'image');
    text(sid, `images=${images.length} mime=${images.map((b) => b.mimeType).join(',')}`);
    return end(id);
  }
  text(sid, '2');
  end(id);
}

let buffer = '';
process.stdin.on('data', (chunk: Buffer) => {
  buffer += chunk.toString('utf8');
  let index = buffer.indexOf('\n');
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf('\n');
    if (!line) continue;
    if (process.env.FAKE_ACP_LLM_CALL_LOG) appendFileSync(process.env.FAKE_ACP_LLM_CALL_LOG, line + '\n');
    const m = JSON.parse(line) as { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown };
    if (m.method === undefined && typeof m.id === 'string' && waiting.has(m.id)) {
      const resolve = waiting.get(m.id)!;
      waiting.delete(m.id);
      resolve(m.result);
      continue;
    }
    switch (m.method) {
      case 'initialize':
        if (process.env.FAKE_ACP_LLM_HANG === '1') break;
        if (CLAUDE) {
          // Shape of claude-agent-acp 0.81.2 (captured 12-03).
          answer(m.id, {
            protocolVersion: 1,
            agentCapabilities: {
              _meta: { claudeCode: { promptQueueing: true }, authStatus: {} },
              loadSession: true,
              promptCapabilities: { image: true, embeddedContext: true },
              mcpCapabilities: { http: true, sse: true },
              sessionCapabilities: { close: {}, fork: {}, list: {}, resume: {} },
            },
            agentInfo: { name: '@agentclientprotocol/claude-agent-acp', version: '0.81.2' },
            authMethods: [{ id: 'claude-ai-login', name: 'Claude login' }],
            _meta: { steering: { supported: true }, goal: { version: 1, controlMethod: '_session/goal', actions: ['set', 'clear'] } },
          });
          break;
        }
        answer(m.id, {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
            sessionCapabilities: {
              ...(process.env.FAKE_ACP_LLM_LOAD_ONLY === '1' ? {} : { resume: {} }),
              close: {}, load: {}, list: {},
            },
            _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
          },
          agentInfo: { name: 'Antigravity ACP Server', version: '1.5.20' },
          authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }],
        });
        break;
      case 'session/new': {
        if (process.env.FAKE_ACP_LLM_AUTH === '1') { fail(m.id, -32000, 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth access token has been revoked"}}'); break; }
        const sessionId = `fake-session-${process.pid}-${++sessionSeq}`;
        const mcp = (m.params?.mcpServers ?? []) as McpEntry[];
        if (process.env.FAKE_ACP_LLM_REJECT_MCP === '1' && mcp.length > 0) { fail(m.id, -32602, 'mcpServers not supported'); break; }
        const id = m.id;
        if (JSON.stringify(m.params?._meta ?? null).includes('MARK:hang-open')) { mark('open-started'); break; }
        void attachMcp(mcp).then((attached) => {
        const advertised = process.env.FAKE_ACP_LLM_MODELS
          ? JSON.parse(process.env.FAKE_ACP_LLM_MODELS) as { availableModels: Array<{ modelId: string; name: string }>; currentModelId: string }
          : {
            availableModels: [
              { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
              { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
              { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
            ],
            currentModelId: 'gemini-4-neon-high',
          };
        sessions.set(sessionId, { meta: m.params?._meta ?? null, model: advertised.currentModelId, prompts: 0, mcp, history: [], how: 'new', ...(attached ? { listedTools: attached } : { noMcp: true }) });
        answer(id, {
          sessionId,
          models: advertised,
        });
        });
        break;
      }
      case 'session/set_model': {
        const s = sessions.get(String(m.params?.sessionId));
        if (s) s.model = String(m.params?.modelId);
        answer(m.id, {});
        break;
      }
      case 'session/set_config_option': {
        // claude-agent-acp 0.114 publishes effort as a config option (configId `effort`).
        const s = sessions.get(String(m.params?.sessionId));
        if (process.env.FAKE_ACP_LLM_REFUSE_EFFORT === '1' && m.params?.configId === 'effort') { fail(m.id, -32602, 'effort is not offered'); break; }
        if (s && m.params?.configId === 'effort') s.effort = String(m.params?.value);
        answer(m.id, { configOptions: [] });
        break;
      }
      case 'session/close': sessions.delete(String(m.params?.sessionId)); answer(m.id, {}); break;
      case 'session/resume':
      case 'session/load': {
        const sid = String(m.params?.sessionId);
        const live = sessions.get(sid);
        const saved = live ? { history: live.history, goal: live.goal ?? null } : restore(sid);
        if (!saved) { fail(m.id, -32002, `Resource not found: ${sid}`); break; }
        const how = m.method === 'session/resume' ? 'resumed' : 'loaded';
        const s: FakeSession = { meta: m.params?._meta ?? null, model: 'gemini-4-neon-high', prompts: saved.history.length, first: saved.history[0], mcp: (m.params?.mcpServers ?? []) as McpEntry[], history: [...saved.history], how, ...(saved.goal ? { goal: saved.goal } : {}) };
        if (live?.forkedFrom) s.forkedFrom = live.forkedFrom;
        sessions.set(sid, s);
        const id = m.id;
        void attachMcp(s.mcp).then((attached) => { if (!attached) s.noMcp = true; else s.listedTools = attached; answer(id, {}); });
        break;
      }
      case 'session/fork': {
        const from = String(m.params?.sessionId);
        const src = sessions.get(from) ?? (() => { const r = restore(from); return r ? { history: r.history } as FakeSession : undefined; })();
        if (!src) { fail(m.id, -32002, `Resource not found: ${from}`); break; }
        const sessionId = `fake-fork-${process.pid}-${++sessionSeq}`;
        // Like claude-agent-acp 0.81.2: the fork exists on disk; it must be resumed before a prompt.
        if (STATE) writeFileSync(join(STATE, `session-${sessionId}.json`), JSON.stringify({ history: src.history, goal: null }));
        sessions.set(sessionId, { meta: null, model: 'gemini-4-neon-high', prompts: src.history.length, first: src.history[0], mcp: [], history: [...src.history], how: 'forked-unresumed', forkedFrom: from });
        answer(m.id, { sessionId });
        break;
      }
      case '_session/goal': {
        const s = sessions.get(String(m.params?.sessionId));
        if (!s) { fail(m.id, -32002, 'Session not found'); break; }
        if (m.params?.action === 'set') s.goal = String(m.params?.objective); else delete s.goal;
        persist(String(m.params?.sessionId), s);
        answer(m.id, {});
        break;
      }
      case '_session/steering': {
        const s = sessions.get(String(m.params?.sessionId));
        const t = ((m.params?.prompt ?? []) as Array<{ text?: string }>).map((b) => b.text ?? '').join('');
        if (s?.steer) { s.steer(t); answer(m.id, { outcome: 'injected' }); } else answer(m.id, { outcome: 'promptRequired', reason: 'noRunningTurn' });
        break;
      }
      case 'session/prompt': void prompt(m.id, m.params as never); break;
      case 'session/cancel': mark('cancel-seen'); sessions.get(String(m.params?.sessionId))?.cancel?.(); break;
      default: if (m.id !== undefined) fail(m.id, -32601, `Method not found: ${m.method}`);
    }
  }
});
process.stdin.on('end', () => process.exit(0));

export {};
