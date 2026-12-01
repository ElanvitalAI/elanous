// ELS-CLAUDE-OP-MASTER over the real socket (대표 12-01 13:0x). The Claude OP proof is the injected seam; everything else is the
// live server door. Every expectation is an independent literal.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElsPty } from './core.js';
import { AUTH_PANE_TOKEN_ENV } from './server-auth.js';
import { elsSocketPath, startElsServer, type MasterPeerVerifier } from './server.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });
const state = () => { const dir = mkdtempSync(join(tmpdir(), 'els-master-srv-')); cleanups.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };

const askRaw = (root: string, request: object, authLine?: object): Promise<{ exitCode: number; message: string }> => new Promise((resolve, reject) => {
  const socket = createConnection(elsSocketPath(root));
  let data = '';
  socket.on('connect', () => { if (authLine) socket.write(`${JSON.stringify(authLine)}\n`); socket.write(`${JSON.stringify(request)}\n`); });
  socket.on('data', (chunk) => { data += chunk.toString(); });
  socket.on('end', () => resolve(JSON.parse(data.split('\n').filter(Boolean).pop()!) as { exitCode: number; message: string }));
  socket.on('error', reject);
});

async function world(master: MasterPeerVerifier) {
  const root = state();
  const tokens: string[] = [];
  const fake = (env: Readonly<Record<string, string>>): ElsPty => { tokens.push(env[AUTH_PANE_TOKEN_ENV] ?? ''); return { id: `pty_${tokens.length}`, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} }; };
  const server = await startElsServer({ stateRoot: root, spawn: (_c, _w, _t, env) => fake(env), claudeOpMasterPeer: master });
  if ('exitCode' in server) throw new Error(server.message);
  cleanups.push(() => server.close());
  expect((await askRaw(root, { op: 'new', ws: 'HQ', cwd: '/tmp', command: ['sh'], title: 'First' })).exitCode).toBe(0);
  return { root, tokens };
}

const verified: MasterPeerVerifier = () => ({ grantId: 'session-4242-123456789012', live: () => true });

test('a verified Claude OP session renames a tab (OP-equal) — no token, or a stale token it cannot prove', async () => {
  const { root } = await world(verified);
  expect((await askRaw(root, { op: 'rename', kind: 'tab', id: 'First', name: 'Renamed' })).exitCode).toBe(0);
  const stale = { op: 'auth', token: 'f'.repeat(48) };
  expect((await askRaw(root, { op: 'rename', kind: 'tab', id: 'Renamed', name: 'Again' }, stale)).exitCode).toBe(0);
  const listed = JSON.parse((await askRaw(root, { op: 'ls' })).message) as { tabs: Array<{ label: string }> };
  expect(listed.tabs.map((tab) => tab.label)).toEqual(['Again']);
});

test('without the Claude OP proof the same rename stays refused with the old reason', async () => {
  const { root } = await world(() => undefined);
  const denied = await askRaw(root, { op: 'rename', kind: 'tab', id: 'First', name: 'Stolen' });
  expect(denied.exitCode).toBe(1);
  expect(denied.message).toBe('els: tab rename denied — only OP or the workspace coordinator may rename tabs');
});

test('a caller presenting a hand pane\'s credential is never the master, even with the Claude OP proof', async () => {
  const { root, tokens } = await world(verified);
  const hand = { op: 'auth', token: tokens[0]! };
  const denied = await askRaw(root, { op: 'rename', kind: 'tab', id: 'First', name: 'Stolen' }, hand);
  expect(denied.exitCode).toBe(1);
});

test('a stale-token caller that is NOT the Claude OP session keeps the #41265 refusal of raw typing', async () => {
  const { root } = await world(() => undefined);
  const listed = JSON.parse((await askRaw(root, { op: 'ls' })).message) as { panes: Array<{ pane: string }> };
  const refused = await askRaw(root, { op: 'input-line', pane: listed.panes[0]!.pane, text: 'ls', from: 'test' }, { op: 'auth', token: 'f'.repeat(48) });
  expect(refused.exitCode).toBe(1);
  expect(refused.message).toContain('input-line refused');
});

test('the verified Claude OP session with a stale token types a line into a pane (no «pane token could not be proven»)', async () => {
  const { root } = await world(verified);
  const listed = JSON.parse((await askRaw(root, { op: 'ls' })).message) as { panes: Array<{ pane: string }> };
  const typed = await askRaw(root, { op: 'input-line', pane: listed.panes[0]!.pane, text: 'ls', from: 'test' }, { op: 'auth', token: 'f'.repeat(48) });
  expect(typed.message).not.toContain('could not be proven');
  expect(typed.exitCode).toBe(0);
});
