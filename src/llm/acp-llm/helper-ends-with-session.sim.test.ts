// ACP-HELPER-ENDS-WITH-SESSION — agy keeps the MCP child of a closed session until agy ends. The real bridge and the real helper process:
// the helper ends when its own conversation closes, after the answer it is carrying, and no other helper ends with it.
import { afterEach, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { AcpLlmMcpBridge, type BridgeRoute } from './mcp-bridge.js';

const bridge = new AcpLlmMcpBridge();
const kids: ChildProcess[] = [];
afterEach(() => { for (const k of kids.splice(0)) k.kill(); });

function helper(route: BridgeRoute) {
  const e = route.entry('stdio') as { command: string; args: string[]; env: { name: string; value: string }[] };
  const child = spawn(e.command, e.args, { env: { ...process.env, ...Object.fromEntries(e.env.map(x => [x.name, x.value])) }, stdio: ['pipe', 'pipe', 'inherit'] });
  kids.push(child);
  const lines: string[] = [];
  let wake = (): void => {};
  child.stdout.on('data', (d: Buffer) => { lines.push(...d.toString('utf8').split('\n').filter(Boolean)); wake(); });
  const line = async (n: number): Promise<{ id: number; result: unknown }> => {
    while (lines.length < n) await new Promise<void>(r => { wake = r; });
    return JSON.parse(lines[n - 1]!) as { id: number; result: unknown };
  };
  const ended = new Promise<number | null>(r => child.on('close', r));   // stdin stays open: agy never closes it
  const ask = (id: number, method: string, params: unknown = {}) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  return { child, line, ended, ask, alive: () => child.exitCode === null && child.signalCode === null };
}
const tools = [{ name: 'read', description: 'r', parameters: { type: 'object' } }] as never;

test('the helper of a closed conversation ends by itself · the helper of another conversation goes on', async () => {
  const [a, b] = [await bridge.open(tools), await bridge.open(tools)];
  const [ha, hb] = [helper(a), helper(b)];
  ha.ask(1, 'tools/list'); hb.ask(1, 'tools/list');
  await Promise.all([ha.line(1), hb.line(1)]);
  a.close('done');
  expect(await ha.ended).toBe(0);
  hb.ask(2, 'ping');
  expect((await hb.line(2)).id).toBe(2);
  expect(hb.alive()).toBe(true);
  b.close('done');
  expect(await hb.ended).toBe(0);
});

test('a call open when the conversation closes gets its answer first', async () => {
  const r = await bridge.open(tools), h = helper(r);
  const called = new Promise<void>(res => { r.onCall = () => res(); });
  h.ask(1, 'tools/list'); await h.line(1);
  h.ask(2, 'tools/call', { name: 'read', arguments: {} });
  await called;
  r.close('The conversation was closed.');
  expect(await h.ended).toBe(0);
  expect(await h.line(2)).toMatchObject({ id: 2, result: { isError: true, content: [{ text: 'The conversation was closed.' }] } });
});

test('a helper that starts after its conversation closed ends at once', async () => {
  const r = await bridge.open(tools);
  r.close('done');
  expect(await helper(r).ended).toBe(0);
});
