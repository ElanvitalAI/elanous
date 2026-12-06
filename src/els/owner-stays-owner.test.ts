// OWNER-STAYS-OWNER (대표 12-06 16:03 P0): after the 16:03 els restart the person's terminal (mba → ssh mshq → els) lost
// Shift+Enter, wheel / drag reports and ⌘V. Cause: the CLAUDE-OP control-allow rule (12-06 15:3x) proves «OP seat» for every
// same-uid caller, so the door lifted the person's OWNER attach to an OP peer — and a peer's keys ride the guarded machine
// lane, which refuses ESC sequences (`els input: control sequence or approval letter needs safe paste mode`).
// Scene: control-allow carries that rule · the owner attaches · ESC CR, an SGR wheel report and a bracketed paste reach the PTY.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { attachEls, type AttachFrame } from './attach-client.js';
import { requestEls } from './client.js';
import type { ElsPty } from './core.js';
import { elsSocketPath, startElsServer } from './server.js';
import { AUTH_OWNER_TOKEN_ENV, AUTH_PANE_TOKEN_ENV } from './server-auth.js';

const envPaneAtStart = process.env[AUTH_PANE_TOKEN_ENV];
const envOwnerAtStart = process.env[AUTH_OWNER_TOKEN_ENV];
const envPaneIdAtStart = process.env.ELANOUS_ELS_PANE;
beforeEach(() => { delete process.env[AUTH_PANE_TOKEN_ENV]; delete process.env[AUTH_OWNER_TOKEN_ENV]; delete process.env.ELANOUS_ELS_PANE; });
afterEach(() => {
  if (envPaneAtStart === undefined) delete process.env[AUTH_PANE_TOKEN_ENV]; else process.env[AUTH_PANE_TOKEN_ENV] = envPaneAtStart;
  if (envOwnerAtStart === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV]; else process.env[AUTH_OWNER_TOKEN_ENV] = envOwnerAtStart;
  if (envPaneIdAtStart === undefined) delete process.env.ELANOUS_ELS_PANE; else process.env.ELANOUS_ELS_PANE = envPaneIdAtStart;
});

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const until = async (check: () => boolean, ms = 5_000): Promise<void> => {
  const stop = Date.now() + ms;
  while (!check()) { if (Date.now() > stop) throw new Error('timed out waiting'); await new Promise((resolve) => setTimeout(resolve, 10)); }
};

test('SCENE 16:03: with the CLAUDE-OP control-allow rule, the owner terminal keeps the owner lane — Shift+Enter · wheel · paste reach the pane', async () => {
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-oso-'));
  try {
    const elsDir = dirname(elsSocketPath(root));
    mkdirSync(elsDir, { recursive: true });
    writeFileSync(join(elsDir, 'control-allow.json'), JSON.stringify({ rules: [
      { principal: 'CLAUDE-OP', workspace: '*', pane: '*', actions: ['read', 'status', 'list', 'new', 'rename', 'move', 'close', 'do', 'input'] },
    ] }));
    const state = { writes: [] as string[] };
    const pty: ElsPty = { id: 'pty_1', isAlive: () => true, write: (text) => { state.writes.push(text); }, renderScreen: async () => 'claude › ', onExit: () => {}, kill: () => {}, resize: () => {},
      bracketedPaste: () => true } as ElsPty;
    const started = await startElsServer({ stateRoot: root, spawn: () => pty });
    if ('exitCode' in started) throw new Error(started.message);
    // startElsServer put the owner token in this process env, so attachEls presents it — the person's terminal.
    const pane = (JSON.parse((await requestEls(elsSocketPath(root), { op: 'new', ws: 'OP', cwd: '/work', command: ['sh'] })).message) as { pane: string }).pane;
    const frames: AttachFrame[] = [];
    const errors: string[] = [];
    const attached = attachEls(elsSocketPath(root), pane, { cols: 80, rows: 24 }, { onFrame: (frame) => frames.push(frame), onEnd: () => {}, onError: (m) => errors.push(m) });
    try {
      await until(() => frames.length > 0);
      attached.input('\u001b\r');                       // Shift+Enter
      attached.input('\u001b[<64;10;5M');               // wheel up over the pane (SGR 1006)
      attached.input('\u001b[200~two\nlines\u001b[201~'); // ⌘V, bracketed
      await until(() => state.writes.length >= 3 || errors.length > 0, 3_000).catch(() => {});
      expect(errors).toEqual([]);
      expect(state.writes.join('')).toContain('\u001b\r');
      expect(state.writes.join('')).toContain('\u001b[<64;10;5M');
      expect(state.writes.join('')).toContain('two\nlines');
    } finally { attached.detach(); }
    await started.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
