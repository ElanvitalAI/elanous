import { expect, test } from 'bun:test';
import { atelierServerId } from '../kit/studio-mcp/paid-policy.js';
import { withMcpCallApproval } from './call-approval.js';
import { createMcpProxyRuntime } from './proxy-runtime.js';

function fixture(name = 'gen3d', askTools?: string[]) {
  let calls = 0;
  const runtime = createMcpProxyRuntime({
    serverId: atelierServerId, mcpTool: { name, inputSchema: { type: 'object' } }, askTools,
    authorizer: { isGranted: () => true }, // challenge an old all-authorized row
    client: { async callTool() { calls++; return { content: [{ type: 'text' as const, text: 'fake-result' }] }; } },
  });
  return { runtime, calls: () => calls };
}

test('old authorizedTools without askTools refuses with the Connect instruction even after approval', async () => {
  const f = fixture();
  const response = await withMcpCallApproval(`${atelierServerId}.gen3d`, 'old-row', () => f.runtime.run({}, { surface: 'tui' }));
  expect(response).toMatchObject({ ok: false, output: 'Press Connect in the studio settings to enable this command.' });
  expect(f.calls()).toBe(0);
});

test('askTools alone grants no paid call; the exact approved call runs once and cannot replay', async () => {
  const f = fixture('gen3d', ['gen3d']);
  expect((await f.runtime.run({}, { surface: 'tui' })).ok).toBe(false);
  await withMcpCallApproval(`${atelierServerId}__gen3d`, 'one', async () => {
    expect((await f.runtime.run({}, { surface: 'tui' })).output).toBe('fake-result');
    expect((await f.runtime.run({}, { surface: 'tui' })).ok).toBe(false);
  });
  expect(f.calls()).toBe(1);
});

test('a different command cannot consume the approved gen3d call', async () => {
  const f = fixture('video', ['video']);
  await withMcpCallApproval(`${atelierServerId}.gen3d`, 'one', async () => {
    expect((await f.runtime.run({}, { surface: 'tui' })).ok).toBe(false);
  });
  expect(f.calls()).toBe(0);
});

test('an unlisted future command is paid, while chat panel drawing stays free', async () => {
  const paid = fixture('future.command', ['future.command']);
  expect((await paid.runtime.run({}, { surface: 'tui' })).ok).toBe(false);
  await withMcpCallApproval(`${atelierServerId}.future.command`, 'future', async () => {
    expect((await paid.runtime.run({}, { surface: 'tui' })).output).toBe('fake-result');
  });
  expect(paid.calls()).toBe(1);
  const panel = fixture('panel.generate');
  expect((await panel.runtime.run({}, { surface: 'tui' })).output).toBe('fake-result');
  expect(panel.calls()).toBe(1);
});
