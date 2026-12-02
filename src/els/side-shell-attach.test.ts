// ELS-SIDE-SHELL-PTY-LOOP (대표 12-02) — the person's half of the loop in els: ctrl+b y / Y send the side shell's selection,
// last command block or whole screen to the selected eln tab (one `side-shell capture` request with attach, the server
// writes the file and runs the eln-attach door); a codex/claude tab and a remote tab get one line and nothing is sent.
// Expectations are literals (requests and words a person sees), never built from the code under test.
import { expect, test } from 'bun:test';
import type { AttachFrame, AttachHandlers, Attached } from './attach-client.js';
import { createAttachApp } from './attach-app.js';
import type { ElsResult } from './core.js';
import type { ElsRequest } from './server.js';

const plain = (text: string): string => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function harness(opts: { kind?: string; remote?: boolean; sideShell?: boolean; second?: boolean } = {}) {
  const panes: Array<Record<string, unknown>> = [
    { address: 'w1/t1/p1', workspace: 'work', pane: 'p1', title: 'chat', state: 'idle', cwd: '/work', kind: opts.kind ?? 'eln' },
  ];
  // ELN-INPUT-API §4: the eln tab p1 has its own shell (side-shell:p1); a second eln tab p2 has its own (side-shell:p2).
  if (opts.sideShell !== false) panes.push({ address: 'els-side/t9/s1', workspace: 'els-side', pane: 's1', title: 'side-shell:p1', state: 'idle', cwd: '/work', kind: 'shell' },
    { address: 'els-side/t8/s2', workspace: 'els-side', pane: 's2', title: 'side-shell:p2', state: 'idle', cwd: '/two', kind: 'shell' });
  if (opts.second) panes.push({ address: 'w1/t2/p2', workspace: 'work', pane: 'p2', title: 'second', state: 'idle', cwd: '/two', kind: 'eln' });
  const listing = JSON.stringify({ workspaces: [], tabs: [], panes });
  const requests: ElsRequest[] = [];
  const writes: string[] = [];
  const frames = new Map<string, AttachHandlers>();
  const app = createAttachApp({
    request: async (request): Promise<ElsResult> => {
      requests.push(request);
      if (request.op === 'ls') return { exitCode: 0, message: listing };
      if (request.op === 'side-shell') return { exitCode: 0, message: JSON.stringify({ ok: true, path: '/state/artifacts/side-shell/20261202-210000-ls.md', what: 'last', attached: { ok: true, pane: 'p1', title: 'chat' } }) };
      return { exitCode: 0, message: '' };
    },
    attach: (pane, _size, handlers: AttachHandlers): Attached => { frames.set(pane, handlers); return { input: () => {}, resize: () => {}, scroll: () => {}, detach: () => {} }; },
    write: (text) => { writes.push(text); },
    size: () => ({ cols: 160, rows: 24 }),
    cwd: '/work',
    env: {},
    setInterval: () => 0,
    clearInterval: () => {},
    pollMs: 60_000,
    chatCommand: ['elanous'],
    memory: { load: () => ({}), save: () => {} },
    copy: () => {},
    // A federated host with one eln tab (reach «up»): its rows come from the federation list, never from this owner.
    ...(opts.remote ? { remote: {
      list: async () => ({ exitCode: 0, message: JSON.stringify({ hosts: [{ name: 'msb1', reach: 'up' }], panes: [{ reach: 'up', host: 'msb1', address: 'msb1:w/t/r1', ws: 'w', workspace: 'w', pane: 'r1', title: 'remote chat', state: 'idle', kind: 'eln' }] }) }),
      read: async () => ({ exitCode: 0, message: '' }),
    } } : {}),
  });
  const captures = (): ElsRequest[] => requests.filter((one) => one.op === 'side-shell');
  return { app, captures, frames, screen: () => plain(writes.at(-1) ?? ''), raw: () => writes.at(-1) ?? '' };
}

test('ctrl+b y on an eln tab: one capture of the last command, attached to that tab — the status says so', async () => {
  const h = harness();
  await h.app.start('p1');
  h.app.key('\u0002y');
  await settle();
  expect(h.captures()).toEqual([{ op: 'side-shell', action: 'capture', what: 'last', attach: true, pane: 'p1' } as ElsRequest]);
  expect(h.screen()).toContain('Attached the last shell output to chat');
});

test('ctrl+b Y: the whole shell screen (with scrollback) — works with the panel collapsed, the shell keeps running', async () => {
  const h = harness();
  await h.app.start('p1');
  h.app.key('\u0002Y');
  await settle();
  expect(h.captures()).toEqual([{ op: 'side-shell', action: 'capture', what: 'screen', attach: true, pane: 'p1' } as ElsRequest]);
  expect(h.screen()).toContain('Attached the shell screen to chat');
});

test('a codex / claude tab: «Attach works with eln tabs only» and nothing is captured or pasted', async () => {
  for (const kind of ['codex', 'claude']) {
    const h = harness({ kind });
    await h.app.start('p1');
    h.app.key('\u0002y');
    await settle();
    expect(h.captures()).toEqual([]);
    expect(h.screen()).toContain('Attach works with eln tabs only');
  }
});

test('a remote eln tab: the same one line — a file on this machine cannot reach a remote input line', async () => {
  const h = harness({ remote: true });
  await h.app.start('p1');
  await Bun.sleep(20);
  const y = h.raw().split('\r\n').findIndex((line) => plain(line).includes('remote chat')) + 1;
  expect(y).toBeGreaterThan(1);   // 출처: 내부 문서 `PTY-INTELLIGENCE` §3-5 — the remote row sits under the list head (row 1)
  h.app.key(`\u001b[<0;5;${y}M`);                                // click the remote eln tab in the side list
  h.app.key(`\u001b[<0;5;${y}m`);
  await settle();
  h.app.key('\u0002y');
  await settle();
  expect(h.captures()).toEqual([]);
  expect(h.screen()).toContain('Attach works with eln tabs only');
});

test('no side shell yet: it says how to start one, nothing is sent', async () => {
  const h = harness({ sideShell: false });
  await h.app.start('p1');
  h.app.key('\u0002y');
  await settle();
  expect(h.captures()).toEqual([]);
  expect(h.screen()).toContain('Side shell is not running — ctrl+b T starts it');
});

test('a drag in the shell panel selects; ctrl+b y then sends the selection (not the last output), once', async () => {
  const h = harness();
  await h.app.start('p1');
  h.app.key('\u0002T');                                          // the shell view, keys to it
  await settle();
  const shell = h.frames.get('s1');
  expect(shell).toBeDefined();
  const frame: AttachFrame = { pane: 's1', seq: 1, cols: 36, rows: 22, back: 0, screen: '[screen 36x22 cursor=(row 2, col 2, visible true)]\n% ls\nREADME.md  src\n% ' };
  shell!.onFrame(frame);
  // The panel is 36 columns wide on a 160-column terminal: its border is column 124, its first cell column 125.
  // Row 1 is the panel's title; the shell's first line is row 2.
  h.app.key('\u001b[<0;125;2M');                                 // press on «%» of «% ls»
  h.app.key('\u001b[<32;133;3M');                                // drag to the «d» of «README.md»
  h.app.key('\u001b[<0;133;3m');                                 // release
  expect(h.screen()).toContain('Copied 14 characters · ctrl+b y attaches it to the eln tab');
  h.app.key('\u0002y');
  await settle();
  expect(h.captures()).toEqual([{ op: 'side-shell', action: 'capture', what: 'selection', text: '% ls\nREADME.md', attach: true, pane: 'p1' } as ElsRequest]);
  expect(h.screen()).toContain('Attached the shell selection to chat');
  h.app.key('\u0002y');                                          // the selection was sent: the next ctrl+b y is the last output
  await settle();
  expect(h.captures().at(-1)).toEqual({ op: 'side-shell', action: 'capture', what: 'last', attach: true, pane: 'p1' } as ElsRequest);
});

test('the panel shows the selected eln tab\'s OWN shell: switching tabs switches the shell (the other keeps running)', async () => {
  const h = harness({ second: true });
  await h.app.start('p1');
  h.app.key('\u0002T');                                          // the shell view on tab p1 → its shell s1
  await settle();
  expect([...h.frames.keys()]).toEqual(['p1', 's1']);
  h.app.key('\u0002j');                                          // tab p2 → its shell s2
  await settle();
  expect([...h.frames.keys()]).toEqual(['p1', 's1', 'p2', 's2']);
  h.app.key('\u0002y');                                          // ctrl+b y on p2: p2's shell, attached to p2
  await settle();
  expect(h.captures().at(-1)).toEqual({ op: 'side-shell', action: 'capture', what: 'last', attach: true, pane: 'p2' } as ElsRequest);
});
