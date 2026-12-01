// DISPATCH-REGISTRY-ONE — test universe: the Next TUI REPL's RunShell · Agent · ElsControl each leave exactly one registry
// audit line (tool-runtime.dispatch invoked · scope repl), on the normal path and on the refusal path.
import { afterEach, beforeAll, expect, test } from 'bun:test';
import { debug } from '../debug/log.js';

let buildReplTools: typeof import('./index.js').buildReplTools;
beforeAll(async () => { ({ buildReplTools } = await import('./index.js')); });

const originalSocket = process.env.ELANOUS_ELS_SOCKET;
afterEach(() => {
  if (originalSocket === undefined) delete process.env.ELANOUS_ELS_SOCKET;
  else process.env.ELANOUS_ELS_SOCKET = originalSocket;
});

async function audited(name: string, run: () => Promise<unknown>): Promise<{ result: unknown; lines: Array<Record<string, unknown>> }> {
  const lines: Array<Record<string, unknown>> = [];
  const original = debug.log;
  (debug as { log: typeof debug.log }).log = ((category: string, event: string, data?: Record<string, unknown>) => {
    if (category === 'tool-runtime.dispatch' && event === 'invoked' && data?.requested === name) lines.push(data);
  }) as typeof debug.log;
  try { return { result: await run(), lines }; }
  finally { (debug as { log: typeof debug.log }).log = original; }
}

test('RunShell — a read-only search step runs (normal) and an unapproved write step is denied (refusal): one registry line each', async () => {
  const tools = buildReplTools({ nextTui: true });
  const ok = await audited('RunShell', () => tools.dispatch('RunShell', { script: [
    { id: 'grep', command: ['git', 'grep', '-c', 'DISPATCH-REGISTRY-ONE', '--', 'docs/conductor/WORKER-UNIFY.md'] },
  ] }));
  expect((ok.result as { outcome: string }).outcome).toBe('exit');
  expect(ok.lines).toEqual([{ tool: 'RunShell', requested: 'RunShell', surface: 'tui-next', scope: 'repl', route: 'table' }]);

  const denied = await audited('RunShell', () => tools.dispatch('RunShell', { script: [{ id: 'blocked', command: ['eln', 'memory', 'index'] }] }));
  expect((denied.result as { outcome: string }).outcome).toBe('denied');
  expect(denied.lines).toHaveLength(1);
});

test('Agent — goes through the door to the session runtime (route fallback); a call with no prompt is refused as a value', async () => {
  const tools = buildReplTools({ nextTui: true, sessionId: 'door-test' });
  const refused = await audited('Agent', () => tools.dispatch('Agent', {}));
  expect(JSON.stringify(refused.result)).toMatch(/error|prompt|required/i);
  expect(refused.lines).toEqual([{ tool: 'Agent', requested: 'Agent', surface: 'tui-next', scope: 'repl', route: 'fallback' }]);
});

test('ElsControl — an unknown pane is refused by its door; the call is one registry line (not two, whichever closure is wired)', async () => {
  process.env.ELANOUS_ELS_SOCKET = '/tmp/els-control-door-unreachable.sock';
  const tools = buildReplTools({ nextTui: true });
  const refused = await audited('ElsControl', () => tools.dispatch('ElsControl', { action: 'read', pane: 'missing' }));
  expect(JSON.parse(String(refused.result))).toMatchObject({ tool: 'ElsControl', allowed: false });
  expect(refused.lines).toHaveLength(1);
  expect(refused.lines[0]).toMatchObject({ scope: 'repl', route: 'table' });
});
