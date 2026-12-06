import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { startElsServer } from './server.js';
import { elsHostName, elsSocketPath, type ElsRequest } from './protocol.js';
import { requestEls } from './client.js';
import type { ElsResult } from './core.js';
import { POPUP_WS } from './popup-workspace.js';
import { handleElsPopupTerminal } from '../nexus/api/els-popup-terminal-route.js';

test('popup terminal over the real socket and mobile handler', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'els-popup-door-'));
  const before = process.env.ELANOUS_ELS_OWNER_TOKEN;
  const inheritedPane = process.env.ELANOUS_ELS_PANE_TOKEN;
  delete process.env.ELANOUS_ELS_PANE_TOKEN;
  const writes: string[] = [];
  const server = await startElsServer({ stateRoot, spawn: () => ({
    id: 'test-popup-door', isAlive: () => true, bracketedPasteEnabled: () => true,
    write: bytes => writes.push(bytes), renderScreen: async () => 'before\nafter\n', onExit() {}, kill() {},
  }) });
  try {
    if ('exitCode' in server) throw new Error(server.message);
    const socketPath = elsSocketPath(stateRoot);
    const ask = (request: ElsRequest) => requestEls(socketPath, request);
    const outsider = (request: ElsRequest): Promise<ElsResult> => new Promise((resolve, reject) => {
      const socket = createConnection(socketPath, () => socket.write(JSON.stringify(request) + '\n'));
      let body = '';
      socket.on('data', chunk => {
        body += chunk.toString();
        if (body.includes('\n')) { socket.destroy(); resolve(JSON.parse(body)); }
      });
      socket.on('error', reject);
    });
    const made = await outsider({ op: 'new', ws: POPUP_WS, cwd: homedir(), command: ['sh'], showPopup: true });
    expect(made.exitCode).toBe(0);
    const { pane, address } = JSON.parse(made.message) as { pane: string; address: string };
    const ref = `${elsHostName()}:${address}`;
    const send = { op: 'popup-terminal', action: 'send', pane: ref, text: 'echo prepared' } as const;
    expect((await outsider({ ...send, enter: true })).exitCode).toBe(1);
    expect((await outsider({ ...send, enter: false })).exitCode).toBe(0);
    const controller = crypto.randomUUID();
    const mobile = (action: object) => handleElsPopupTerminal(new Request('http://terminal.test', {
      method: 'POST', body: JSON.stringify({ pane: ref, controller, ...action }),
    }), stateRoot);
    const take = { op: 'popup-terminal', action: 'take', pane: ref, controller: `Mobile:${controller}` } as const;
    expect((await outsider(take)).exitCode).toBe(1);
    const taken = await mobile({ action: 'take' });
    expect({ status: taken.status, body: await taken.json() }).toEqual({ status: 200, body: { ok: true } });
    expect((await mobile({ action: 'type', text: '', enter: true })).status).toBe(200);
    expect(writes).toEqual(['\x1b[200~echo prepared\x1b[201~', '\r']);
    const list = await handleElsPopupTerminal(new Request('http://terminal.test'), stateRoot);
    expect(await list.json()).toMatchObject({ panes: [{ address: ref, inputHolder: 'Mobile' }] });
    expect((await ask({ op: 'popup-terminal', action: 'read', pane, lines: 1 })).message).toBe('after');
    expect((await ask({ op: 'popup-terminal', action: 'close', pane: ref })).exitCode).toBe(0);
    expect(JSON.parse((await ask({ op: 'overlay', action: 'list' })).message).layers).toEqual([]);
  } finally {
    if (!('exitCode' in server)) await server.close();
    if (inheritedPane !== undefined) process.env.ELANOUS_ELS_PANE_TOKEN = inheritedPane;
    if (before === undefined) delete process.env.ELANOUS_ELS_OWNER_TOKEN;
    else process.env.ELANOUS_ELS_OWNER_TOKEN = before;
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
