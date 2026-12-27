import { toolPermissionOptions } from './approval-options.js';
import { automationMayUse } from './automation-tools.js';
import { acpApprovalGatedDispatch } from './core-turn-bridge.js';
import { browserChatApproval } from '../browser-shared/browser-chat-approval.js';
import { expect, test } from 'bun:test';
import { acpApprovalTitle, createAcpSessionApprovalPolicy, requiresAcpToolApproval } from './tool-approval.js';
import { atelierServerId } from '../kit/studio-mcp/paid-policy.js';
import { createMcpProxyRuntime } from '../mcp/proxy-runtime.js';
import { withMcpCallApproval } from '../mcp/call-approval.js';

test('site-open card metadata controls the standing-site option', () => {
  expect(toolPermissionOptions('leak', 'desktop_browser_open', 'en', false, { browserConfirmation: { kind: 'site-open', allowAlways: false } }).map(option => option.name)).toEqual(['Allow once', 'Not now']);
  expect(toolPermissionOptions('long', 'desktop_browser_open', 'en', false, { browserConfirmation: { kind: 'site-open', allowAlways: true } }).map(option => option.name)).toEqual(['Allow once', 'Always for this site', 'Not now']);
});

test('paid wire names always ask, including unmarked commands', async () => {
  const name = `${atelierServerId}__gen3d`;
  expect(requiresAcpToolApproval(name)).toBe(true);
  expect(requiresAcpToolApproval(`${atelierServerId}__future`)).toBe(true);
  expect(requiresAcpToolApproval(`${atelierServerId}__booth__place`)).toBe(false);
  const policy = createAcpSessionApprovalPolicy();
  let asks = 0;
  const respond = async () => { asks++; return 'allow-always' as const; };
  const request = { toolCallId: 'one', toolName: name };
  expect((await policy.resolve('s', request, respond)).allowed).toBe(true);
  expect((await policy.resolve('s', { ...request, toolCallId: 'two' }, respond)).allowed).toBe(true);
  expect(asks).toBe(2);
});

test('a paid proxy consumes only the exact approved call even with an old grant', async () => {
  let calls = 0;
  const runtime = createMcpProxyRuntime({ serverId: atelierServerId, askTools: ['gen3d'], mcpTool: { name: 'gen3d', inputSchema: { type: 'object' } },
    client: { async callTool() { calls++; return { content: [{ type: 'text', text: 'done' }] }; } },
    authorizer: { isGranted: () => true } });
  const ctx = { surface: 'tui' as const };
  expect((await runtime.run({}, ctx)).ok).toBe(false);
  await withMcpCallApproval(`${atelierServerId}__gen3d`, 'call-1', async () => {
    expect((await runtime.run({}, ctx)).output).toBe('done');
    expect((await runtime.run({}, ctx)).ok).toBe(false);
  });
  expect(calls).toBe(1);
});


test('paid titles use command names, known and unknown prices, and recovery has no new charge', async () => {
  expect(acpApprovalTitle(`${atelierServerId}.gen3d`)).toBe('Generate a 3D model · Costs up to $0.60');
  expect(acpApprovalTitle(`${atelierServerId}.future`)).toBe('future · Price not known before running');
  for (const name of ['gen3d', 'video']) {
    expect(acpApprovalTitle(`${atelierServerId}.${name}`, { request_id: 'paid-id' })).toEndWith(' · No new charge');
    expect(acpApprovalTitle(`${atelierServerId}.${name}`, { request_id: 'paid-id', image_path: 'new.jpg' })).not.toEndWith(' · No new charge');
    expect(toolPermissionOptions('one', `${atelierServerId}.${name}`).map(o => o.kind)).toEqual(['allow_once', 'reject_once']);
    expect(automationMayUse(`${atelierServerId}.${name}`, true)).toBe(false);
  }
});

test('a row without askTools cannot spend even with a per-call approval and an old grant', async () => {
  let calls = 0;
  const runtime = createMcpProxyRuntime({ serverId: atelierServerId, mcpTool: { name: 'gen3d', inputSchema: { type: 'object' } },
    client: { async callTool() { calls++; return { content: [] }; } }, authorizer: { isGranted: () => true } });
  const result = await withMcpCallApproval(`${atelierServerId}.gen3d`, 'not-connected', () => runtime.run({}, { surface: 'tui' }));
  expect(result.output).toBe('Press Connect in the studio settings to enable this command.');
  expect(calls).toBe(0);
});

test('a paid call keeps the browser approval context and the one-call MCP token together', async () => {
  const requestApproval = async () => 'deny-once' as const;
  let paidAsks = 0, calls = 0;
  const proxy = createMcpProxyRuntime({ serverId: atelierServerId, askTools: ['gen3d'],
    mcpTool: { name: 'gen3d', inputSchema: { type: 'object' } }, authorizer: { isGranted: () => false },
    client: { async callTool() { calls++; return { content: [{ type: 'text', text: 'done' }] }; } } });
  const signal = new AbortController().signal;
  const dispatch = acpApprovalGatedDispatch({
    isAborted: () => false, requestApproval,
    approvePaidTool: async () => { paidAsks++; return { allowed: true }; },
  } as never, async () => {
    expect(browserChatApproval.getStore()?.request).toBe(requestApproval);
    expect(browserChatApproval.getStore()?.signal).toBe(signal);
    return proxy.run({}, { surface: 'tui' });
  }, signal);
  expect(await dispatch(`${atelierServerId}__gen3d`, {}, { callId: 'both-gates' } as never)).toMatchObject({ output: 'done' });
  expect(paidAsks).toBe(1); expect(calls).toBe(1);
  expect(browserChatApproval.getStore()).toBeUndefined();
});
