import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-FAKE-ACP-LLM-SERVER-195577',
  title: 'Fake ACP server responsibility split',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'fixture');
    mkdirSync(root, { recursive: true });
    const names = ['fake-acp-llm-server.ts', 'fake-acp-llm-sessions.ts', 'fake-acp-llm-mcp-transport.ts'];
    for (const name of names) copyFileSync(join(process.cwd(), 'test/fixtures', name), join(root, name));
    const sources = names.map(name => readFileSync(join(root, name), 'utf8'));
    if (sources[0]!.split('\n').length - 1 >= 433 || !sources[0]!.includes("from './fake-acp-llm-sessions'") || !sources[0]!.includes("from './fake-acp-llm-mcp-transport'") || sources.slice(1).some(s => /from ['"]\.\/fake-acp-llm-server/.test(s)) || sources[1]!.includes('fake-acp-llm-mcp-transport')) {
      return { ok: false, diff: 'Split or acyclic dependency graph missing' };
    }
    const child = spawn(process.execPath, [join(root, names[0]!)], { env: { ...process.env, FAKE_ACP_LLM_STATE: root, FAKE_ACP_LLM_FLAVOR: 'claude' }, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const send = (id: number, method: string, params: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const reply = async (id: number): Promise<any> => {
      for (;;) { const line = await lines.next(); if (line.done) throw new Error('server exited'); const frame = JSON.parse(line.value); if (frame.id === id) return frame; }
    };
    try {
      send(1, 'initialize', {});
      const init = await reply(1);
      send(2, 'session/new', { mcpServers: [] });
      const opened = await reply(2);
      const sid = opened.result.sessionId;
      send(3, '_session/goal', { sessionId: sid, action: 'set', objective: 'ship' });
      await reply(3);
      send(4, 'session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'MARK:goal' }] });
      let text = '';
      for (;;) { const line = await lines.next(); if (line.done) throw new Error('server exited'); const frame = JSON.parse(line.value); if (frame.method === 'session/update' && frame.params.update.content?.text) text += frame.params.update.content.text; if (frame.id === 4) break; }
      send(5, 'not/a/method', {});
      const unknown = await reply(5);
      const saved = JSON.parse(readFileSync(join(root, `session-${sid}.json`), 'utf8'));
      ctx.recorder.event('fake-acp.split', { text, saved, unknown: unknown.error, agent: init.result.agentInfo.name });
      if (text !== 'goal=ship' || saved.goal !== 'ship' || JSON.stringify(saved.history) !== '["MARK:goal"]' || unknown.error.code !== -32601 || unknown.error.message !== 'Method not found: not/a/method' || init.result.agentInfo.name !== '@agentclientprotocol/claude-agent-acp') return { ok: false, diff: 'ACP behavior changed' };
      return { ok: true };
    } finally { child.kill(); lines.return?.(); }
  },
}];
