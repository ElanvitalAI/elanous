import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-62599-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { createControlledBackend, createElsMcpSession, type ElsMcpBackend } from '../../../els/mcp-serve.js';
import { acpSessionPrincipal } from '../../../acp/els-acp-serve.js';

test('real MCP session enforces grants, rejects strangers and broken files, and audits each request', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-62599-'));
  try {
    const events: unknown[] = [];
    const context = { universeRoot, recorder: { event(name: string, data: unknown) { events.push({ name, data }); } } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
    expect(events).toEqual([{ name: 'mcp-explicit-grants', data: {
      allowed: 'visible screen', refusedWorkspace: -32001, refusedPrincipal: -32001, refusedBroken: -32001,
      calls: ['p1'], results: ['executing', 'executed', 'denied', 'denied', 'denied'],
    } }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('ACP keeps the seatless default while MCP remains grant-only', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62599-acp-'));
  try {
    const calls: string[] = [];
    const inner: ElsMcpBackend = {
      ls: async () => ({ exitCode: 0, message: '' }),
      read: async principal => { calls.push(principal.id); return { exitCode: 0, message: 'screen' }; },
      do: async () => ({ exitCode: 1, message: 'unexpected' }),
      input: async () => ({ exitCode: 1, message: 'unexpected' }),
      newPane: async () => ({ exitCode: 1, message: 'unexpected' }),
      status: async () => ({ exitCode: 1, message: 'unexpected' }),
    };
    const lookup = async (pane: string) => ({ workspace: 'project', pane, shell: false });
    writeFileSync(join(root, 'control-allow.json'), JSON.stringify({ rules: [{ principal: 'acp-session:one', workspace: 'project', pane: '*', actions: ['read'] }] }));
    const backend = createControlledBackend({ stateDir: root, inner, lookup });
    const acp = acpSessionPrincipal('one');
    expect((await backend.read(acp, 'p1')).message).toBe('screen');
    writeFileSync(join(root, 'control-allow.json'), JSON.stringify({ rules: [] }));
    expect((await backend.read({ kind: 'mcp-stdio', id: 'mcp-stdio:other' }, 'p1')).denied?.reason).toBe('not in control-allow.json');
    expect((await createControlledBackend({ stateDir: root, inner, lookup, readOnly: true }).read(acp, 'p1')).denied?.reason).toBe('read-only MCP surface: principal not authorized in control-allow.json');
    expect(calls).toEqual(['acp-session:one']);
    const rows = readFileSync(join(root, 'control-audit.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.map(row => row.result)).toEqual(['executing', 'executed', 'denied', 'denied']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('revoking an MCP grant before the control door checks policy denies the read', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62599-revoke-'));
  try {
    const allowFile = join(root, 'control-allow.json');
    writeFileSync(allowFile, JSON.stringify({ rules: [{ principal: 'mcp-stdio:allowed', workspace: 'project', pane: '*', actions: ['read'] }] }));
    let calls = 0;
    const inner: ElsMcpBackend = {
      ls: async () => ({ exitCode: 0, message: '' }),
      read: async () => { calls++; return { exitCode: 0, message: 'private screen' }; },
      do: async () => ({ exitCode: 1, message: 'unexpected' }),
      input: async () => ({ exitCode: 1, message: 'unexpected' }),
      newPane: async () => ({ exitCode: 1, message: 'unexpected' }),
      status: async () => ({ exitCode: 1, message: 'unexpected' }),
    };
    let revoked = false;
    const backend = createControlledBackend({ stateDir: root, inner, lookup: async pane => ({ workspace: 'project', pane, shell: false }), now: () => {
      if (!revoked) { revoked = true; writeFileSync(allowFile, '{"rules":[]}'); }
      return 1000;
    } });
    const session = createElsMcpSession(backend);
    await session.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'allowed' } } }));
    const response = JSON.parse((await session.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'els_read', arguments: { address: 'p1' } } })))!);
    expect(response.error?.code).toBe(-32001);
    expect(calls).toBe(0);
    expect(readFileSync(join(root, 'control-audit.jsonl'), 'utf8')).toContain('"result":"denied"');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('independent sessions deny concurrent ungranted reads and recover after an interrupted allowlist', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62599-concurrent-'));
  try {
    const allowFile = join(root, 'control-allow.json');
    const grant = JSON.stringify({ rules: [{ principal: 'mcp-stdio:allowed', workspace: 'project', pane: '*', actions: ['read'] }] });
    writeFileSync(allowFile, grant);
    const calls: string[] = [];
    const inner: ElsMcpBackend = {
      ls: async () => ({ exitCode: 0, message: '' }),
      read: async (principal, address) => { calls.push(`${principal.id}:${address}`); return { exitCode: 0, message: 'visible screen' }; },
      do: async () => ({ exitCode: 1, message: 'unexpected' }),
      input: async () => ({ exitCode: 1, message: 'unexpected' }),
      newPane: async () => ({ exitCode: 1, message: 'unexpected' }),
      status: async () => ({ exitCode: 1, message: 'unexpected' }),
    };
    const backend = createControlledBackend({ stateDir: root, inner, lookup: async pane => ({ workspace: 'project', pane, shell: false }) });
    const sessions = [createElsMcpSession(backend), createElsMcpSession(backend)];
    const send = async (index: number, id: number, method: string, params: object) => JSON.parse((await sessions[index]!.handleLine(JSON.stringify({ jsonrpc: '2.0', id, method, params })))!);
    await Promise.all(sessions.map((_, index) => send(index, 1, 'initialize', { clientInfo: { name: 'stranger' } })));
    const read = (index: number, id: number) => send(index, id, 'tools/call', { name: 'els_read', arguments: { address: 'p1' } });
    const denied = await Promise.all([read(0, 2), read(1, 2)]);
    expect(denied.map(row => row.error?.code)).toEqual([-32001, -32001]);
    await send(0, 3, 'initialize', { clientInfo: { name: 'allowed' } });
    writeFileSync(allowFile, '{broken');
    expect((await read(0, 4)).error?.code).toBe(-32001);
    writeFileSync(allowFile, grant);
    expect((await read(0, 5)).result?.content?.[0]?.text).toBe('visible screen');
    expect(calls).toEqual(['mcp-stdio:allowed:p1']);
    const rows = readFileSync(join(root, 'control-audit.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.map(row => row.result)).toEqual(['denied', 'denied', 'denied', 'executing', 'executed']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
