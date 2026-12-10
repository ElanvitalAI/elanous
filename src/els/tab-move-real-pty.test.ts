import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { requestEls } from './public-client.js';
import { elsSocketPath, startElsServer } from './server.js';
import { resolveBatonIdentity } from './baton-identity.js';
import { updateAllElsTabs, type UpdateAllDeps, type UpdatePane, type UpdateSeatRow } from './update-all.js';

test('ambiguous baton identity restarts OP onto the desired build during update-all', async () => {
  const old = 'a'.repeat(40), desired = 'b'.repeat(40);
  const pane = (seat: string, pid: number): UpdatePane => ({ address: `host:${seat}`, host: 'host', reach: 'local', seat, state: 'idle', cwd: `/w/${seat}`, kind: 'eln', pid });
  const row = (seat: string, pid: number, sha: string): UpdateSeatRow => ({ id: seat, seat, kind: 'tui', sessionId: seat, ownerPid: pid, workdir: `/w/${seat}`, alive: true, build: { sha, source: 'installed' } });
  const seats = [row('OP', 101, old), row('TC', 102, desired)];
  const migrations: string[] = [], skipped: string[] = [];
  let now = 0;
  const deps: UpdateAllDeps = {
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ panes: [pane('OP', 101), pane('TC', 102)], hosts: [{ name: 'host', reach: 'local' }] }),
    seats: () => seats,
    migrate: async seat => {
      migrations.push(seat);
      if (seat === 'OP') seats[0] = row('OP', 103, desired);
      return { status: 'success', reason: 'accepted' };
    },
    now: () => now, sleep: async ms => { now += ms; }, timeoutMs: 1000,
    baton: {
      acting: 'TC',
      hand: async () => {
        const identity = resolveBatonIdentity({ automatic: true, credential: { seat: 'HAND-1', pane: 'op-pane' }, peer: { seat: 'OP', pane: 'op-pane' } });
        return identity.kind === 'ambiguous' ? { ok: false, reason: 'els baton: ambiguous identity' } : { ok: true };
      },
      giveBack: async () => true,
      skip: async reason => { skipped.push(reason); },
    },
  };
  const result = await updateAllElsTabs(deps);
  expect(result.ok).toBe(true);
  expect(migrations).toContain('OP');
  expect(seats[0]!.build?.sha).toBe(desired);
  expect(result.rows.find(row => row.seat === 'OP')).toMatchObject({ result: 'updated', executedSha: desired });
  expect(skipped).toHaveLength(0);
});

test('non-ambiguous baton hand refusal still skips OP during update-all', async () => {
  const old = 'a'.repeat(40), desired = 'b'.repeat(40);
  const pane = (seat: string, pid: number): UpdatePane => ({ address: `host:${seat}`, host: 'host', reach: 'local', seat, state: 'idle', cwd: `/w/${seat}`, kind: 'eln', pid });
  const row = (seat: string, pid: number, sha: string): UpdateSeatRow => ({ id: seat, seat, kind: 'tui', sessionId: seat, ownerPid: pid, workdir: `/w/${seat}`, alive: true, build: { sha, source: 'installed' } });
  const seats = [row('OP', 101, old), row('TC', 102, desired)];
  const migrations: string[] = [], skipped: string[] = [];
  let now = 0;
  const deps: UpdateAllDeps = {
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ panes: [pane('OP', 101), pane('TC', 102)], hosts: [{ name: 'host', reach: 'local' }] }),
    seats: () => seats,
    migrate: async seat => { migrations.push(seat); return { status: 'success', reason: 'accepted' }; },
    now: () => now, sleep: async ms => { now += ms; }, timeoutMs: 1000,
    baton: {
      acting: 'TC',
      hand: async () => ({ ok: false, reason: 'baton already active' }),
      giveBack: async () => true,
      skip: async reason => { skipped.push(reason); },
    },
  };
  const result = await updateAllElsTabs(deps);
  expect(migrations).not.toContain('OP');
  expect(seats[0]!.build?.sha).toBe(old);
  expect(result.rows.find(row => row.seat === 'OP')?.detail).toContain('baton already active');
  expect(skipped).toHaveLength(1);
});

test('moving a tab preserves a real holder PTY, cwd and authenticated pane credential', async () => {
  const root = mkdtempSync('/tmp/els-move-');
  const names = ['ELANOUS_ELS_OWNER_TOKEN', 'ELANOUS_ELS_PANE_TOKEN', 'ELANOUS_ELS_PANE', 'ELANOUS_ELS_SOCKET', 'ELANOUS_ELS_WS', 'ELANOUS_ELS_RUNTIME_TOKEN_FILE', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_SKIP_LOGIN_ENV'] as const;
  const saved = Object.fromEntries(names.map(k => [k, process.env[k]]));
  for (const k of names) delete process.env[k];
  process.env.ELANOUS_SKIP_LOGIN_ENV = '1';
  const socket = elsSocketPath(root);
  let server: Awaited<ReturnType<typeof startElsServer>> | undefined;
  const panes: string[] = [];
  try {
    server = await startElsServer({ stateRoot: root });
    if ('exitCode' in server) throw new Error(server.message);
    expect((await requestEls(socket, { op: 'seat-set', seat: 'OP' })).exitCode).toBe(0);
    const make = async (ws: string) => {
      const r = await requestEls(socket, { op: 'new', ws, cwd: root, command: ['/bin/sh'] });
      expect(r.exitCode, r.message).toBe(0);
      const pane = (JSON.parse(r.message) as { pane: string }).pane;
      panes.push(pane); return pane;
    };
    const pane = await make('alpha');
    await make('beta');
    const journal = JSON.parse(readFileSync(join(root, 'els', 'journal.json'), 'utf8')) as { panes: { id: string; tabId: string }[] };
    const tab = journal.panes.find(p => p.id === pane)!.tabId;
    const list = async () => JSON.parse((await requestEls(socket, { op: 'ls' })).message) as { panes: { pane: string; ptyId: string; cwd: string; workspace: string }[] };
    const before = (await list()).panes.find(p => p.pane === pane)!;
    expect(before.ptyId).toBeTruthy();
    expect(before.cwd).toBe(root);
    const client = new URL('./public-client.js', import.meta.url).pathname;
    writeFileSync(join(root, 'probe.mjs'), `import {writeFileSync, renameSync} from 'node:fs';\nimport {requestEls} from ${JSON.stringify(client)};\nconst r=await requestEls(process.env.ELANOUS_ELS_SOCKET,{op:'ls'});\nconst out=JSON.stringify({token:process.env.ELANOUS_ELS_PANE_TOKEN,cwd:process.cwd(),result:r.exitCode});\nwriteFileSync(process.argv[2]+'.tmp',out);renameSync(process.argv[2]+'.tmp',process.argv[2]);\n`);
    const probe = async (file: string) => {
      const sent = await requestEls(socket, { op: 'input', pane, bytes: `${process.execPath} ./probe.mjs ${file}\r` });
      expect(sent.exitCode, sent.message).toBe(0);
      const path = join(root, file);
      const end = Date.now() + 20000;
      while (!existsSync(path) && Date.now() < end) await Bun.sleep(50);
      expect(existsSync(path)).toBe(true);
      return JSON.parse(readFileSync(path, 'utf8')) as { token: string; cwd: string; result: number };
    };
    const first = await probe('one');
    expect(first.token).toMatch(/^[0-9a-f]{48}$/);
    expect(first.cwd).toBe(realpathSync(root));
    expect(first.result).toBe(0);
    const moved = await requestEls(socket, { op: 'move-tab', tab, ws: 'beta' });
    expect(moved.exitCode, moved.message).toBe(0);
    const after = (await list()).panes.find(p => p.pane === pane)!;
    expect(after.ptyId).toBe(before.ptyId);
    expect(realpathSync(after.cwd)).toBe(realpathSync(before.cwd));
    expect(after.workspace).toBe('beta');
    const second = await probe('two');
    expect(second).toEqual(first);
  } finally {
    if (server && !('exitCode' in server)) {
      for (const pane of panes) await requestEls(socket, { op: 'close', pane, confirmed: true });
      await server.close();
    }
    for (const k of names) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    rmSync(root, { recursive: true, force: true });
  }
}, 90000);
