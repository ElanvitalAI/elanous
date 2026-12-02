// ELS-TOOL-SHELL-PROOF (0.4.2 «무터미널 도구 셸 pane 증명 — auth-fallback:unprovable-pane-credential ×150-200/h 해소»).
// Live: a hand seat's tool shell (Claude Code · codex `Bash` — spawned `setsid`, no controlling tty) presented its
// pane token, but `processIdentity` reads a tty it does not have, so `verifyPanePeer` could never prove the
// descent: the seat fell to the local-operator fallback (`auth-fallback:unprovable-pane-credential`, ×150-200/hour)
// — an AGENT wearing the person-only operator role — and `els tab rename/close` was refused
// («only OP or the workspace coordinator»). The ttyless proof (verifyPanePeerTtyless: start-time birth, exact
// claimed pane, stable chain) keeps the seat's own pane role: rename/close of the seat's OWN tab passes from the
// tool shell, another seat's tab and a forged token stay refused, and no fallback audit line is written.
// The receipt runs THIS FILE detached (setsid — genuinely ttyless); the pane binding is the injected seam.
// Expectations are independent literals.
import { afterEach, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ElsPty } from './core.js';
import { verifyPanePeerTtyless, processIdentity } from './peer-seat.js';
import { runtimeProcessIdentity, type RuntimeProcess } from './seat-runtime.js';
import { AUTH_PANE_TOKEN_ENV } from './server-auth.js';
import { elsSocketPath, startElsServer } from './server.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });

const ask = (root: string, request: object, authLine?: object): Promise<{ exitCode: number; message: string }> => new Promise((resolve, reject) => {
  const socket = createConnection(elsSocketPath(root));
  let data = '';
  socket.on('connect', () => { if (authLine) socket.write(`${JSON.stringify(authLine)}\n`); socket.write(`${JSON.stringify(request)}\n`); });
  socket.on('data', (chunk) => { data += chunk.toString(); });
  socket.on('end', () => resolve(JSON.parse(data.split('\n').filter(Boolean).pop()!) as { exitCode: number; message: string }));
  socket.on('error', reject);
});

test('verifyPanePeerTtyless proves the descent from the start-time identity and rejects replays', () => {
  const row = (pid: number, ppid: number, start: string): RuntimeProcess => ({ pid, ppid, uid: 501, start, name: 'proc' });
  const proc = new Map<number, RuntimeProcess>([
    [500, row(500, 400, '50:0')], [400, row(400, 300, '40:0')],
    [300, row(300, 200, '30:0')], [200, row(200, 100, '20:0')],
  ]);
  const identity = (pid: number) => proc.get(pid);
  const binding = () => ({ pid: 200, start: '20:0', generation: 'g1' });
  const shells = () => [{ pane: 'p9', pid: 200 }];
  const expect500 = row(500, 400, '50:0');
  expect(verifyPanePeerTtyless(500, 501, 'p9', binding, shells, expect500, identity)).toBe(true);
  // the captured peer is another pid (a forged caller) — unproven
  expect(verifyPanePeerTtyless(500, 501, 'p9', binding, shells, row(501, 400, '51:0'), identity)).toBe(false);
  expect(verifyPanePeerTtyless(500, 501, 'p9', binding, shells, undefined, identity)).toBe(false);
  // a uid crossing denies
  expect(verifyPanePeerTtyless(500, 502, 'p9', binding, shells, expect500, identity)).toBe(false);
  // a claimed pane that owns no shell in the list denies
  expect(verifyPanePeerTtyless(500, 501, 'p7', binding, shells, expect500, identity)).toBe(false);
  // another pane's shell on the chain (cross-pane replay) denies
  expect(verifyPanePeerTtyless(500, 501, 'p9', binding, () => [{ pane: 'p8', pid: 300 }, { pane: 'p9', pid: 200 }], expect500, identity)).toBe(false);
  // the binding generation drifts between the two reads inside one proof — unproven
  let reads = 0;
  const drifting = () => ({ pid: 200, start: '20:0', generation: ++reads === 1 ? 'g1' : 'g2' });
  expect(verifyPanePeerTtyless(500, 501, 'p9', drifting, shells, expect500, identity)).toBe(false);
  // a mid-proof pid reuse (start re-read unstable) denies
  const calls = new Map<number, number>();
  const reused = (pid: number): RuntimeProcess | undefined => {
    const count = (calls.get(pid) ?? 0) + 1; calls.set(pid, count);
    return count > 1 && pid === 300 ? row(300, 200, '31:0') : proc.get(pid);
  };
  expect(verifyPanePeerTtyless(500, 501, 'p9', binding, shells, expect500, reused)).toBe(false);
  // a cycle in the chain denies
  const cyclic = new Map<number, RuntimeProcess>(proc);
  cyclic.set(400, row(400, 500, '40:0'));
  expect(verifyPanePeerTtyless(500, 501, 'p9', binding, shells, expect500, (pid) => cyclic.get(pid))).toBe(false);
});

/** One server: a HAND-13 pane (the seat this tool shell lives in) and a HAND-17 tab in the same workspace.
 *  The HAND-13 pane's PTY binding is this process's runtime identity (start-time — needs no tty). */
async function world() {
  const root = mkdtempSync(join(tmpdir(), 'els-tool-shell-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const runtimeSelf = runtimeProcessIdentity(process.pid);
  if (!runtimeSelf) throw new Error('no runtime identity for the test process');
  const binding = { pid: process.pid, start: runtimeSelf.start, generation: 'tool-shell-fixture' };
  const tokens: string[] = [];
  const server = await startElsServer({
    stateRoot: root,
    spawn: (_command: readonly string[], _cwd: string, _title: string, env: Readonly<Record<string, string>>): ElsPty => {
      tokens.push(env[AUTH_PANE_TOKEN_ENV] ?? '');
      return tokens.length === 1
        ? { id: 'pty_own', pid: process.pid, processBinding: binding, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} }
        : { id: `pty_${tokens.length}`, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} };
    },
  });
  if ('exitCode' in server) throw new Error(server.message);
  cleanups.push(() => server.close());
  server.core.newPane({ ws: 'HND', cwd: '/tmp/hq-workspace/HAND-13', command: ['sh'], title: 'HAND-13', ownerSeat: 'HAND-13', parent: { kind: 'hand', seat: 'HAND-13', workspaces: ['HND'] } });
  server.core.newPane({ ws: 'HND', cwd: '/tmp/hq-workspace/HAND-17', command: ['sh'], title: 'HAND-17', ownerSeat: 'HAND-17', parent: { kind: 'hand', seat: 'HAND-17', workspaces: ['HND'] } });
  const listed = JSON.parse((await ask(root, { op: 'ls' })).message) as { tabs: Array<{ id: string; label: string }> };
  return { root, token: tokens[0]!, ownTab: listed.tabs.find(t => t.label === 'HAND-13')!.id, otherTab: listed.tabs.find(t => t.label === 'HAND-17')!.id };
}

test('a detached tool shell (setsid · no tty) presenting its own pane token renames and closes its own tab', async () => {
  if (!process.env.ELS_TOOL_SHELL_NO_TTY) {
    // Detached (setsid): the child has no controlling tty, exactly like a Claude Code · codex `Bash` tool shell.
    const child = spawn(process.execPath, ['test', import.meta.path, '-t', 'a detached tool shell'], {
      env: { ...process.env, ELS_TOOL_SHELL_NO_TTY: '1', NO_COLOR: '1' },
      detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const read = (stream: NodeJS.ReadableStream | null) => new Promise<string>(resolve => {
      if (!stream) return resolve('');
      let text = '';
      stream.setEncoding?.('utf8');
      stream.on('data', (chunk: string) => { text += chunk; });
      stream.on('end', () => resolve(text));
      stream.on('error', () => resolve(text));
    });
    const [out, err] = await Promise.all([read(child.stdout), read(child.stderr)]);
    const code = await new Promise<number>(resolve => child.on('exit', (c) => resolve(c ?? -1)));
    expect({ code, output: out + err }).toMatchObject({ code: 0, output: expect.stringContaining('1 pass') });
    return;
  }
  if (process.platform !== 'darwin') return; // peer credentials and proc_bsdinfo are darwin-only

  // The premise receipt: a setsid process has no controlling tty, so the tty-pinned proof alone cannot run.
  expect(processIdentity(process.pid)).toBeUndefined();
  const { root, token, ownTab, otherTab } = await world();
  const auth = { op: 'auth', token };

  // The receipt: the seat's OWN tab renames and closes from the tool shell (exit 0, no operator role).
  const renamed = await ask(root, { op: 'rename', kind: 'tab', id: ownTab, name: 'HAND-13-RENAMED' }, auth);
  expect(renamed.exitCode).toBe(0);
  const closed = await ask(root, { op: 'close-tab', tab: ownTab, confirmed: true }, auth);
  expect(closed.exitCode).toBe(0);
  const listed = JSON.parse((await ask(root, { op: 'ls' })).message) as { tabs: Array<{ label: string }> };
  expect(listed.tabs.map(tab => tab.label)).toEqual(['HAND-17']);

  // Another seat's tab stays refused — the tool shell is neither OP nor the workspace coordinator nor its owner.
  const stolen = await ask(root, { op: 'rename', kind: 'tab', id: otherTab, name: 'Stolen' }, auth);
  expect(stolen.exitCode).toBe(1);
  expect(stolen.message).toBe('els: tab rename denied — only OP or the workspace coordinator may rename tabs');

  // No operator fallback was recorded for the proven tool shell: the unprovable audit stays silent (≤5/h is
  // this change's bar; a proven tool shell writes none at all).
  const audit = join(dirname(elsSocketPath(root)), 'local-operator-audit.jsonl');
  const lines = existsSync(audit) ? readFileSync(audit, 'utf8') : '';
  expect(lines.split('\n').filter(line => line.includes('unprovable-pane-credential')).length).toBe(0);
});

test('a forged pane token from the same detached shell shape is still refused', async () => {
  if (!process.env.ELS_TOOL_SHELL_NO_TTY) {
    const child = spawn(process.execPath, ['test', import.meta.path, '-t', 'a forged pane token'], {
      env: { ...process.env, ELS_TOOL_SHELL_NO_TTY: '1', NO_COLOR: '1' },
      detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const read = (stream: NodeJS.ReadableStream | null) => new Promise<string>(resolve => {
      if (!stream) return resolve('');
      let text = '';
      stream.setEncoding?.('utf8');
      stream.on('data', (chunk: string) => { text += chunk; });
      stream.on('end', () => resolve(text));
      stream.on('error', () => resolve(text));
    });
    const [out, err] = await Promise.all([read(child.stdout), read(child.stderr)]);
    const code = await new Promise<number>(resolve => child.on('exit', (c) => resolve(c ?? -1)));
    expect({ code, output: out + err }).toMatchObject({ code: 0, output: expect.stringContaining('1 pass') });
    return;
  }
  if (process.platform !== 'darwin') return;
  const { root, ownTab } = await world();
  const forged = await ask(root, { op: 'rename', kind: 'tab', id: ownTab, name: 'Forged' }, { op: 'auth', token: 'f'.repeat(48) });
  expect(forged.exitCode).toBe(1);
});