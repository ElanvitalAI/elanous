import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAttachApp } from './attach-app.js';
import { requestEls } from './client.js';
import type { ClientLayout } from './client-layout.js';
import { watchOverlays } from './overlay-watch-client.js';
import { elsSocketPath, startElsServer } from './server.js';

test('attached screens push their own layout and confirm side commands', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'els-layout-'));
  const transport = await startElsServer({ stateRoot, mailWake: false, stall: false, spawn: () => { throw new Error('Unexpected PTY'); } });
  if (!('close' in transport)) throw new Error(transport.message);
  const socket = elsSocketPath(stateRoot);
  const events: string[] = [];
  const makeScreen = (viewer: string, cols: number) => {
    const size = { cols, rows: 24 };
    const app = createAttachApp({
      request: async () => ({ exitCode: 0, message: JSON.stringify({ panes: [
        { address: 'workspace/tab/pane', workspace: 'Workspace', tab: 'tab', pane: 'pane', title: 'Terminal', state: 'idle', cwd: stateRoot },
      ] }) }),
      attach: () => ({ input() {}, resize() {}, scroll() {}, detach() {} }),
      overlays: { viewerId: viewer, watch: (stack, side) => watchOverlays(socket, stack, viewer, side) },
      write() {},
      size: () => size,
      cwd: stateRoot,
      env: {},
      setInterval: () => 0,
      clearInterval() {},
      pollMs: 1000,
      chatCommand: ['elanous'],
      memory: { load: () => ({}), save() {} },
      log: (event) => { events.push(event); },
    });
    return { app, size };
  };
  const where = async (): Promise<(ClientLayout & { id: string })[]> => {
    const result = await requestEls(socket, { op: 'where' });
    expect(result.exitCode).toBe(0);
    return JSON.parse(result.message);
  };
  const waitFor = async (matches: (rows: Awaited<ReturnType<typeof where>>) => boolean) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const rows = await where();
      if (matches(rows)) return rows;
      await Bun.sleep(10);
    }
    throw new Error(`Unexpected screen layout: ${JSON.stringify(await where())}`);
  };
  const a = makeScreen('a', 160);
  const b = makeScreen('b', 120);
  try {
    expect(await where()).toEqual([]);
    await a.app.start('pane');
    const [first] = await waitFor((rows) => rows[0]?.selectedPane === 'pane');
    if (!first) throw new Error('No layout reported');
    expect(first.selectedTab).toBe('tab');
    expect(first.right.shown).toBe(false);

    expect((await requestEls(socket, { op: 'side-panel', command: { action: 'view', view: 'files' } })).exitCode).toBe(0);
    expect((await where())[0]?.right).toMatchObject({ shown: true, view: 'files', hiddenBySize: false });
    expect(events).toContain('els.side-tab');

    expect((await requestEls(socket, { op: 'side-panel', command: { action: 'width', width: '25%' } })).exitCode).toBe(0);
    expect((await where())[0]?.right.width).toBe(40);
    a.size.cols = 50;
    a.app.resized();
    const narrow = await waitFor((rows) => rows[0]?.size.cols === 50);
    expect(narrow[0]?.right).toMatchObject({ shown: false, width: 0, hiddenBySize: true, focus: false });

    await b.app.start('pane');
    const screens = await waitFor((rows) => rows.length === 2 && rows[1]?.selectedPane === 'pane');
    expect(screens.map((row) => row.size.cols)).toEqual([50, 120]);
    expect(screens[0]?.id).toBe(first.id);
    expect(screens[1]?.id).not.toBe(first.id);
    expect(screens[1]?.right.hiddenBySize).toBe(false);
    expect((await requestEls(socket, { op: 'side-panel', command: { action: 'hide' } })).message).toContain('Multiple els screens');

    b.app.key('\u0002q');
    await b.app.done;
    await waitFor((rows) => rows.length === 1);
    expect((await requestEls(socket, { op: 'side-panel', command: { action: 'hide' } })).exitCode).toBe(0);
    expect((await where())[0]?.right.hiddenBySize).toBe(false);
  } finally {
    a.app.key('\u0002q');
    b.app.key('\u0002q');
    await transport.close();
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
