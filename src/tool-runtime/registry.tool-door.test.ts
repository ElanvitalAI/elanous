// DISPATCH-REGISTRY-ONE (WORKER-UNIFY §6-5) — a surface-owned tool table enters through the registry door: one audit line per
// call, never twice for a closure that delegates to a registered runtime, a nested call under another name counted on its own.
import { afterEach, describe, expect, test } from 'bun:test';
import { debug } from '../debug/log.js';
import { _unregisterToolRuntimeForTest, dispatchThroughToolDoor, dispatchToolByName, registerToolRuntime, type ToolDoorHandler } from './registry.js';
import type { ToolRuntime } from './types.js';

const PROBE = 'test-tool-door-probe';
afterEach(() => { _unregisterToolRuntimeForTest(PROBE); });

function capture<T>(fn: () => Promise<T>): Promise<{ result: T; rows: Array<Record<string, unknown>> }> {
  const rows: Array<Record<string, unknown>> = [];
  const original = debug.log;
  (debug as { log: typeof debug.log }).log = ((category: string, event: string, data?: Record<string, unknown>) => {
    if (category === 'tool-runtime.dispatch' && event === 'invoked') rows.push(data ?? {});
  }) as typeof debug.log;
  return fn().then(result => ({ result, rows }), e => { throw e; }).finally(() => { (debug as { log: typeof debug.log }).log = original; });
}

const probe: ToolRuntime = {
  id: PROBE,
  spec: { name: PROBE, description: 'probe', input_schema: { type: 'object', properties: {} } },
  run: async () => ({ ok: true }) as never,
} as never;

describe('dispatchThroughToolDoor', () => {
  test('table hit → one line (scope · route table) and the handler result; args are not logged', async () => {
    const table = new Map<string, ToolDoorHandler>([['Echo', async args => ({ echoed: args.v })]]);
    const { result, rows } = await capture(() => dispatchThroughToolDoor({ scope: 'repl', surface: 'tui-next', table, name: 'Echo', args: { v: 1, token: 'sk-secret' } }));
    expect(result).toEqual({ echoed: 1 });
    expect(rows).toEqual([{ tool: 'Echo', requested: 'Echo', surface: 'tui-next', scope: 'repl', route: 'table' }]);
    expect(JSON.stringify(rows)).not.toContain('sk-secret');
  });

  test('a name the table lacks → fallback, one line route fallback · no fallback → refused as a value (route missing)', async () => {
    const table = new Map<string, ToolDoorHandler>();
    const fb = await capture(() => dispatchThroughToolDoor({ scope: 'repl', surface: 'tui-next', table, name: 'Agent', args: {}, fallback: async () => ({ via: 'session-runtime' }) }));
    expect(fb.result).toEqual({ via: 'session-runtime' });
    expect(fb.rows.map(r => r.route)).toEqual(['fallback']);
    const miss = await capture(() => dispatchThroughToolDoor({ scope: 'repl', surface: 'tui-next', table, name: 'Nope', args: {} }));
    // ONE-TOOL-DISPATCH (§2-4) — the one unknown-tool answer (was «No tool 'Nope' in repl»).
    expect(miss.result).toEqual({ error: "Tool 'Nope' not available in repl.", code: 'UNKNOWN_TOOL', tool: 'Nope' });
    expect(miss.rows.map(r => r.route)).toEqual(['missing']);
  });

  test('a door closure that delegates to the registered runtime of the SAME name is counted once', async () => {
    registerToolRuntime(probe as never);
    const table = new Map<string, ToolDoorHandler>([[PROBE, async args => dispatchToolByName(PROBE, args, { surface: 'dashboard' } as never)]]);
    const { rows } = await capture(() => dispatchThroughToolDoor({ scope: 'repl', surface: 'tui-next', table, name: PROBE, args: {} }));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scope: 'repl', route: 'table' });
  });

  test('a nested call under ANOTHER name (an Agent child tool) is its own call: two lines', async () => {
    registerToolRuntime(probe as never);
    const table = new Map<string, ToolDoorHandler>([['Agent', async () => dispatchToolByName(PROBE, {}, { surface: 'dashboard' } as never)]]);
    const { rows } = await capture(() => dispatchThroughToolDoor({ scope: 'repl', surface: 'tui-next', table, name: 'Agent', args: {} }));
    expect(rows.map(r => r.tool)).toEqual(['Agent', PROBE]);
  });

  test('a dead audit sink never blocks the call (fail-open)', async () => {
    const original = debug.log;
    (debug as { log: typeof debug.log }).log = (() => { throw new Error('sink down'); }) as typeof debug.log;
    try {
      const table = new Map<string, ToolDoorHandler>([['Echo', async () => 'ran']]);
      expect(await dispatchThroughToolDoor({ scope: 'repl', surface: 'tui-next', table, name: 'Echo', args: {} })).toBe('ran');
    } finally { (debug as { log: typeof debug.log }).log = original; }
  });
});
