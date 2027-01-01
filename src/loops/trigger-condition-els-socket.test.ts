import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConditionProbes } from './trigger-conditions.js';

test('condition probes read local els over its socket, and reject broken answers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'els-probe-'));
  mkdirSync(join(root, 'els'));
  const env = ['ELANOUS_STATE_DIR', 'ELANOUS_ELS_PANE_TOKEN', 'ELANOUS_ELS_OWNER_TOKEN', 'ELANOUS_ELS_RUNTIME_TOKEN_FILE'] as const;
  const saved = env.map(key => process.env[key]);
  process.env.ELANOUS_STATE_DIR = root;
  for (const key of env.slice(1)) delete process.env[key];
  let message = JSON.stringify({ panes: [
    { seat: 'tc', workspace: 'TC', status: { state: 'IDLE', since: 123 } },
    { seat: 'op', workspace: 'OP', status: { state: 'WORKING', since: 456 } },
  ] });
  let exitCode = 0;
  const requests: unknown[] = [];
  const server = createServer(socket => socket.once('data', data => {
    requests.push(JSON.parse(data.toString().trim()));
    socket.end(JSON.stringify({ exitCode, message }) + '\n');
  }));
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(join(root, 'els', 'els.sock'), resolve));
    const p = defaultConditionProbes();
    expect(await p.idleSeats!()).toEqual([{ seat: 'TC', sinceMs: 123 }]);
    expect(await p.seatsWithPane!()).toBe(2);
    expect(requests).toEqual([{ op: 'ls' }, { op: 'ls' }]);
    message = '{}';
    await expect(p.idleSeats!()).rejects.toThrow('panes');
    message = 'not json';
    await expect(p.seatsWithPane!()).rejects.toThrow();
    exitCode = 1; message = 'no permission';
    await expect(p.idleSeats!()).rejects.toThrow('no permission');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (let i = 0; i < env.length; i++) {
      if (saved[i] === undefined) delete process.env[env[i]!]; else process.env[env[i]!] = saved[i];
    }
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
