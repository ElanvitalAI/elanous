import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { McpEntry } from './fake-acp-llm-sessions';

// ── minimal MCP client over the session's servers (http or stdio) ──
export const stdioClients = new Map<string, { child: ChildProcessWithoutNullStreams; waiting: Map<number, (v: unknown) => void>; seq: number }>();
export async function mcpRequest(entry: McpEntry, method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (entry.url) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    for (const h of entry.headers ?? []) headers[h.name] = h.value;
    const res = await fetch(entry.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }) });
    return await res.json() as Record<string, unknown>;
  }
  const key = `${entry.command} ${(entry.args ?? []).join(' ')} ${JSON.stringify(entry.env)}`;
  let c = stdioClients.get(key);
  if (!c) {
    const env: Record<string, string> = { ...(process.env as Record<string, string>) };
    for (const e of entry.env ?? []) env[e.name] = e.value;
    const child = spawn(entry.command!, entry.args ?? [], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const client = { child, waiting: new Map<number, (v: unknown) => void>(), seq: 0 };
    let buf = '';
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      let i = buf.indexOf('\n');
      while (i >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); i = buf.indexOf('\n');
        if (!line) continue;
        const m = JSON.parse(line) as { id?: number };
        const w = typeof m.id === 'number' ? client.waiting.get(m.id) : undefined;
        if (w) { client.waiting.delete(m.id!); w(m); }
      }
    });
    stdioClients.set(key, client);
    c = client;
  }
  const id = ++c.seq;
  return await new Promise((resolve) => {
    c!.waiting.set(id, resolve as (v: unknown) => void);
    c!.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}
