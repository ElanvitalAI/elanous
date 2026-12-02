// ASIDE-ELS-MCP-READONLY: read-only `els mcp serve --read-only` connection for Aside
// with per-workspace/per-pane authorization boundary and control-door audit on every write attempt.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AllowRule } from './control.js';
import type { ElsResult } from './core.js';
import {
  ASIDE_ELS_MCP_SERVER_NAME,
  buildAsideElsMcpConfig,
  createControlledBackend,
  createElsMcpSession,
  ELS_MCP_DENIED,
  ELS_MCP_READONLY_TOOL_NAMES,
  type ElsMcpBackend,
  type ElsMcpPrincipal,
} from './mcp-serve.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const req = (id: number, method: string, params: Record<string, unknown> = {}) =>
  JSON.stringify({ jsonrpc: '2.0', id, method, params });

const PANES_JSON = JSON.stringify({
  panes: [
    { workspace: 'demo', tab: 't1', pane: 'p-public', address: 'demo/t1/p-public', title: 'preview-worker' },
    { workspace: 'demo', tab: 't1', pane: 'p-other', address: 'demo/t1/p-other', title: 'other-worker' },
    { workspace: 'ops', tab: 't1', pane: 'p-secret', address: 'ops/t1/p-secret', title: 'op-seat' },
  ],
});

const LOOKUP: Record<string, { workspace: string; pane: string; shell: boolean }> = {
  'p-public': { workspace: 'demo', pane: 'p-public', shell: false },
  'p-other': { workspace: 'demo', pane: 'p-other', shell: false },
  'p-secret': { workspace: 'ops', pane: 'p-secret', shell: true },
};

function makeInnerBackend() {
  const calls: Array<{ op: string; principal: string; arg?: unknown }> = [];
  const inner: ElsMcpBackend = {
    ls: async (p: ElsMcpPrincipal): Promise<ElsResult> => {
      calls.push({ op: 'ls', principal: p.id });
      return { exitCode: 0, message: PANES_JSON };
    },
    read: async (p, address) => {
      calls.push({ op: 'read', principal: p.id, arg: address });
      return { exitCode: 0, message: `SCREEN:${address}` };
    },
    do: async (p, address, text) => {
      calls.push({ op: 'do', principal: p.id, arg: `${address}:${text}` });
      return { exitCode: 0, message: 'EXECUTED' };
    },
    input: async (p, address, text) => {
      calls.push({ op: 'input', principal: p.id, arg: `${address}:${text}` });
      return { exitCode: 0, message: 'TYPED' };
    },
    newPane: async (p, input) => {
      calls.push({ op: 'new', principal: p.id, arg: input });
      return { exitCode: 0, message: '{"pane":"p-new"}' };
    },
    status: async (p, address) => {
      calls.push({ op: 'status', principal: p.id, arg: address });
      if (!address) return { exitCode: 0, message: PANES_JSON };
      return { exitCode: 0, message: JSON.stringify({ pane: address, state: 'working' }) };
    },
  };
  return { inner, calls };
}

function makeControlDir(rules: readonly AllowRule[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'aside-mcp-ro-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'control-allow.json'), JSON.stringify({ rules }, null, 2));
  return dir;
}

describe('ASIDE-ELS-MCP-READONLY', () => {
  test('tools/list exposes only ls/read/status and write tools are denied (-32001) + audited even under wildcard allow rule', async () => {
    const dir = makeControlDir([
      { principal: 'mcp-stdio:aside', workspace: '*', pane: '*', actions: ['list', 'read', 'status', 'do', 'new'] },
    ]);
    const { inner, calls } = makeInnerBackend();
    const backend = createControlledBackend({
      stateDir: dir,
      inner,
      lookup: async (pane) => LOOKUP[pane],
      readOnly: true,
    });
    const session = createElsMcpSession(backend, { readOnly: true });

    await session.handleLine(req(1, 'initialize', { clientInfo: { name: 'aside' } }));
    const listed = JSON.parse((await session.handleLine(req(2, 'tools/list')))!);
    expect(listed.result.tools.map((t: { name: string }) => t.name)).toEqual([...ELS_MCP_READONLY_TOOL_NAMES]);

    // Write tools must be denied at the control door with -32001 even though control-allow.json granted wildcard access.
    const doResp = JSON.parse((await session.handleLine(req(3, 'tools/call', {
      name: 'els_do',
      arguments: { address: 'demo/t1/p-public', text: 'rm -rf /tmp/test' },
    })))!);
    expect(doResp.error.code).toBe(ELS_MCP_DENIED);

    const newResp = JSON.parse((await session.handleLine(req(4, 'tools/call', {
      name: 'els_new',
      arguments: { ws: 'demo', command: ['new-pane'] },
    })))!);
    expect(newResp.error.code).toBe(ELS_MCP_DENIED);

    // Direct backend.input is also denied in read-only mode.
    const inputRes = await backend.input({ kind: 'mcp-stdio', id: 'mcp-stdio:aside' }, 'demo/t1/p-public', 'hello');
    expect(inputRes.denied).toBeDefined();

    // Inner executor NEVER ran for any write action.
    expect(calls).toEqual([]);

    // Audit log captured the denied write attempts.
    const audit = readFileSync(join(dir, 'control-audit.jsonl'), 'utf8');
    expect(audit).toContain('read-only MCP surface');
  });

  test('per-workspace and per-pane authorization boundary scopes ls/resources/read/status cleanly', async () => {
    const dir = makeControlDir([
      { principal: 'mcp-stdio:aside', workspace: '*', pane: '*', actions: ['list', 'read', 'status'] },
    ]);
    const { inner, calls } = makeInnerBackend();
    const backend = createControlledBackend({
      stateDir: dir,
      inner,
      lookup: async (pane) => LOOKUP[pane],
      readOnly: true,
      allowedWorkspaces: ['demo'],
      allowedPanes: ['p-public'],
    });
    const session = createElsMcpSession(backend, { readOnly: true });
    await session.handleLine(req(1, 'initialize', { clientInfo: { name: 'aside' } }));

    // els_ls and resources/list only return authorized panes (ops/p-secret & demo/p-other filtered out).
    const lsResp = JSON.parse((await session.handleLine(req(2, 'tools/call', { name: 'els_ls', arguments: {} })))!);
    const lsPayload = JSON.parse(lsResp.result.content[0].text) as { panes: Array<{ pane: string }> };
    expect(lsPayload.panes.map((p) => p.pane)).toEqual(['p-public']);

    const resList = JSON.parse((await session.handleLine(req(3, 'resources/list')))!);
    expect(resList.result.resources.map((r: { uri: string }) => r.uri)).toEqual(['els://pane/demo/t1/p-public/screen']);

    // Authorized pane succeeds for read, status, and resources/read.
    const okRead = JSON.parse((await session.handleLine(req(4, 'tools/call', { name: 'els_read', arguments: { address: 'demo/t1/p-public' } })))!);
    expect(okRead.result.content[0].text).toBe('SCREEN:demo/t1/p-public');

    const okStatus = JSON.parse((await session.handleLine(req(5, 'tools/call', { name: 'els_status', arguments: { address: 'demo/t1/p-public' } })))!);
    expect(okStatus.result.isError).toBeUndefined();

    // Unauthorized workspace (ops/p-secret) and unauthorized sibling pane (demo/p-other) are denied with -32001.
    const deniedSecret = JSON.parse((await session.handleLine(req(6, 'tools/call', { name: 'els_read', arguments: { address: 'ops/t1/p-secret' } })))!);
    expect(deniedSecret.error.code).toBe(ELS_MCP_DENIED);

    const deniedSibling = JSON.parse((await session.handleLine(req(7, 'resources/read', { uri: 'els://pane/demo/t1/p-other/screen' })))!);
    expect(deniedSibling.error.code).toBe(ELS_MCP_DENIED);

    const deniedSub = JSON.parse((await session.handleLine(req(8, 'resources/subscribe', { uri: 'els://pane/ops/t1/p-secret/screen' })))!);
    expect(deniedSub.error.code).toBe(ELS_MCP_DENIED);

    // Inner read never saw p-secret or p-other.
    expect(calls.filter((c) => c.op === 'read').map((c) => c.arg)).toEqual(['demo/t1/p-public']);
  });

  test('default-deny control-allow.json rejects unknown principals even on read-only tools', async () => {
    const dir = makeControlDir([
      { principal: 'mcp-stdio:aside', workspace: 'demo', pane: 'p-public', actions: ['list', 'read', 'status'] },
    ]);
    const { inner, calls } = makeInnerBackend();
    const backend = createControlledBackend({
      stateDir: dir,
      inner,
      lookup: async (pane) => LOOKUP[pane],
      readOnly: true,
    });
    const session = createElsMcpSession(backend, { readOnly: true });
    await session.handleLine(req(1, 'initialize', { clientInfo: { name: 'stranger-extension' } }));

    const lsResp = JSON.parse((await session.handleLine(req(2, 'tools/call', { name: 'els_ls', arguments: {} })))!);
    expect(lsResp.error.code).toBe(ELS_MCP_DENIED);
    expect(calls).toEqual([]);
  });

  test('bare readOnly session never invokes underlying write methods even without controlled wrapper', async () => {
    const { inner, calls } = makeInnerBackend();
    const session = createElsMcpSession(inner, { readOnly: true });
    const doResp = JSON.parse((await session.handleLine(req(1, 'tools/call', { name: 'els_do', arguments: { address: 'demo/t1/p-public', text: 'hi' } })))!);
    const newResp = JSON.parse((await session.handleLine(req(2, 'tools/call', { name: 'els_new', arguments: {} })))!);
    expect(doResp.error.code).toBe(ELS_MCP_DENIED);
    expect(newResp.error.code).toBe(ELS_MCP_DENIED);
    expect(calls).toEqual([]);
  });

  test('buildAsideElsMcpConfig emits read-only stdio command with explicit workspace/pane scopes', () => {
    const cfg = buildAsideElsMcpConfig({
      elnBin: '/usr/local/bin/eln',
      allowedWorkspaces: ['demo'],
      allowedPanes: ['p-public'],
    });
    expect(cfg).toEqual({
      name: ASIDE_ELS_MCP_SERVER_NAME,
      transport: 'stdio',
      command: '/usr/local/bin/eln',
      args: ['els', 'mcp', 'serve', '--read-only', '--allow-ws', 'demo', '--allow-pane', 'p-public'],
      readOnly: true,
      tools: ['els_ls', 'els_read', 'els_status'],
      allowedWorkspaces: ['demo'],
      allowedPanes: ['p-public'],
    });
  });
});
