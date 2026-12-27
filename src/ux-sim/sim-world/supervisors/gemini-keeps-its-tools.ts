// GEMINI-KEEPS-ITS-TOOLS — agy started answers without our tools (12-25, HQ at load 100): the bun relay that carried them came up
// late and was dropped in silence, the model went for its own shell, was refused, and we told it «tools are not available».
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { debug } from '../../../debug/log.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmMcpBridge } from '../../../llm/acp-llm/mcp-bridge.js';
import { AcpLlmPool, defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { makeAcpLlmProvider, type AcpCallMetrics } from '../../../llm/acp-llm/provider.js';
import type { LLMMessage } from '../../../llm/types.js';
import type { LLMToolSpec } from '../../../llm/tool-spec.js';
import type { SimWorldScenario } from '../types.js';

const tool = (name: string): LLMToolSpec => ({ name, description: name, parameters: { type: 'object', properties: { command: { type: 'string' } } } }) as LLMToolSpec;

interface Work { answer: string; ran: string[]; tools: string[]; error: string | null; prompts: string[]; argv: string; metrics: AcpCallMetrics[] }

/** One piece of work with a Bash tool, on a pretend agy. */
async function work(root: string, name: string, prompt: string, env: Record<string, string> = {}, tools = [tool('Bash')]): Promise<Work> {
  const log = join(root, `${name}.jsonl`);
  const profile = { ...ACP_LLM_BACKENDS.agy, spec: async () => ({ id: 'fake-acp-llm', label: 'pretend agy', command: process.execPath, args: [resolve('test/fixtures/fake-acp-llm-server.ts')], npmPackage: '', npmVersion: '0', transport: 'acp' as const }) };
  const pool = new AcpLlmPool(profile, { cwd: root, policy: { ...defaultPoolPolicy(), mcpListGraceMs: 50 }, env: { FAKE_ACP_LLM_CALL_LOG: log, ...env }, readRssMb: async () => 10 });
  const metrics: AcpCallMetrics[] = [];
  const llm = makeAcpLlmProvider('agy', { pool, installed: () => true, onMetrics: (m) => metrics.push({ ...m }) });
  const messages: LLMMessage[] = [{ role: 'user', content: prompt }];
  const ran: string[] = []; let answer = ''; let error: string | null = null;
  try {
    for (let turn = 0; turn < 6; turn++) {
      const calls: Array<{ id: string; name: string; args: Record<string, unknown> }> = []; answer = '';
      for await (const e of llm.streamChat!(messages, { tools, sessionId: name })) { if (e.type === 'text') answer += e.delta; if (e.type === 'tool_call') calls.push(e); }
      if (!calls.length) break;
      ran.push(...calls.map((c) => c.name));
      messages.push({ role: 'assistant', content: calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.args })) } as LLMMessage,
        { role: 'user', content: calls.map((c) => ({ type: 'tool_result', tool_use_id: c.id, content: 'on branch main' })) } as LLMMessage);
    }
  } catch (e) { error = (e as { kind?: string }).kind ?? String(e); }
  await pool.dispose();
  const wire = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { method?: string; params?: { prompt?: Array<{ text?: string }>; mcpServers?: Array<{ url?: string; args?: string[] }> } });
  return {
    answer, ran, error, metrics,
    prompts: wire.filter((m) => m.method === 'session/prompt').map((m) => m.params?.prompt?.[0]?.text ?? ''),
    tools: wire.filter((m) => m.method === 'session/new').map((m) => (m.params?.mcpServers?.[0]?.url ? 'http' : m.params?.mcpServers?.length ? 'stdio' : 'none')),
    argv: JSON.stringify(wire.filter((m) => m.method === 'session/new').map((m) => m.params?.mcpServers?.map((s) => [s.url, s.args]))),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'gemini-keeps-its-tools',
  title: 'A Gemini answer starts only with our tools attached, and a refused shell of its own does not end the work',
  async run(ctx) {
    const seen: string[] = []; const log = debug.log;
    debug.log = ((category: string, event: string, data?: unknown, o?: never) => { seen.push(JSON.stringify(data ?? null)); return log.call(debug, category, event, data as never, o); }) as typeof debug.log;
    const bridge = new AcpLlmMcpBridge();
    try {
      // 1. It goes for its own shell, twice; it is told which tools are its own and finishes with them.
      const own = await work(ctx.universeRoot, 'own', 'MARK:own-shell2');
      const goesOn = own.answer === 'did it: on branch main' && own.ran.join() === 'Bash' && own.tools.join() === 'http'
        && own.prompts.slice(1).every((p) => p.includes('Bash') && !p.includes('not available'));
      // 2. A call that really has no tools is still told so.
      const bare = await work(ctx.universeRoot, 'bare', 'MARK:own-shell', {}, []);
      const honest = bare.prompts.length === 2 && bare.prompts[1]!.includes('not available') && bare.ran.length === 0;
      // 3. The tools were missed once (a late start): attached again before anything is asked.
      const late = await work(ctx.universeRoot, 'late', 'MARK:own-shell', { FAKE_ACP_LLM_MCP_DROP: '1' });
      const again = late.answer === 'did it: on branch main' && late.tools.length === 2;
      // 4. A version that takes no http server gets the old way.
      const old = await work(ctx.universeRoot, 'old', 'MARK:own-shell', { FAKE_ACP_LLM_MCP_NO_HTTP: '1' });
      const falls = old.answer === 'did it: on branch main' && old.tools.join() === 'http,stdio';
      // 5. Missed twice: the work is not started, and the failure has its own name.
      const never = await work(ctx.universeRoot, 'never', 'MARK:own-shell', { FAKE_ACP_LLM_MCP_DROP: '9' });
      const named = never.error === 'tools_unattached' && never.prompts.length === 0 && never.tools.length === 2;
      // 6. The address: this computer only, one key for one conversation's tools, nothing after it is closed, no key in argv or logs.
      const [a, b] = [await bridge.open([tool('OnlyA')]), await bridge.open([tool('OnlyB')])];
      const key = (r: typeof a): string => (r.entry('http') as { headers: Array<{ value: string }> }).headers[0]!.value;
      const ask = async (auth: string, method: string, params = {}): Promise<{ status: number; body: string }> => {
        const r = await fetch(bridge.url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        return { status: r.status, body: await r.text() };
      };
      const [listA, cross, noKey] = [await ask(key(a), 'tools/list'), await ask(key(a), 'tools/call', { name: 'OnlyB', arguments: {} }), await ask('', 'tools/list')];
      const keyA = key(a); a.close('done');
      const closed = await ask(keyA, 'tools/list'); const other = await ask(key(b), 'tools/list');
      const doors = { listA: listA.body.includes('OnlyA') && !listA.body.includes('OnlyB'), cross: cross.body.includes('Unknown tool'), noKey: noKey.status, closed: closed.status, other: other.body.includes('OnlyB'), local: bridge.url.startsWith('http://127.0.0.1:') };
      const shut = doors.listA && doors.cross && doors.noKey === 401 && doors.closed === 401 && doors.other && doors.local;
      const keys = readFileSync(join(ctx.universeRoot, 'own.jsonl'), 'utf8').match(/Bearer ([A-Za-z0-9_-]{20,})/g) ?? [];
      const hidden = keys.length > 0 && keys.every((k) => !own.argv.includes(k.slice(7)) && !seen.some((s) => s.includes(k.slice(7))));
      const out = { goesOn, honest, again, falls, named, shut, hidden };
      ctx.recorder.event('gemini-keeps-its-tools', { ...out, doors });
      return Object.values(out).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify({ ...out, doors, own, bare, late, old, never }).slice(0, 4000) };
    } finally { debug.log = log; await bridge.close(); }
  },
}];
