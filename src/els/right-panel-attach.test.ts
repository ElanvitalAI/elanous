// ELS-RIGHT-SIDETAB PR2 (대표 12-02 10:2x «파일탐색기에서 선택 후 첨부 — eln 으로 · 다른 cli 는 지원이 쉽지 않다 · 옵시디언(메모폴더)»):
// Space marks files, `a` hands them to the selected tab ONLY when it is an eln tab (the eln-attach door — never path text);
// the Obsidian view shows the fixed vault (no tab following), read-only, `a` attaches the note.
// Expectations are literals (cells, bytes and words a person sees), never built from the code under test.
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AttachHandlers, Attached } from './attach-client.js';
import { createAttachApp } from './attach-app.js';
import type { ElsRequest } from './server.js';
import type { ElsResult } from './core.js';
import { createFileExplorerView } from './right-views/file-explorer.js';
import { createObsidianView } from './right-views/obsidian.js';

const plain = (text: string): string => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
const root = mkdtempSync(join(tmpdir(), 'els-right-attach-'));
const dirA = join(root, 'projA');
const vault = join(root, 'vault');
mkdirSync(join(dirA, 'alpha'), { recursive: true });
writeFileSync(join(dirA, 'note.txt'), 'hello\n');
writeFileSync(join(dirA, 'plan.md'), '# plan\n');
mkdirSync(join(vault, 'daily'), { recursive: true });
writeFileSync(join(vault, 'ideas.md'), '# Ideas\n\nside panel first\n');
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

test('files view: Space marks files (●, the folder is skipped), `a` hands the marked paths to the attach door and clears them', () => {
  const calls: { paths: readonly string[]; source: string }[] = [];
  const view = createFileExplorerView({ changed: () => {}, home: root, attach: (paths, source) => { calls.push({ paths, source }); return true; } });
  view.cwdChange!({ dir: dirA, host: '' });
  view.key(' ');                                                 // on alpha/ (a folder): not marked, steps down
  view.key(' ');                                                 // note.txt
  view.key(' ');                                                 // plan.md
  const shown = view.render({ w: 40, h: 8 }, true).map(plain).join('\n');
  expect(shown).toContain('2 marked');
  expect(shown).toContain('● note.txt');
  expect(shown).toContain('● plan.md');
  expect(shown).not.toContain('● ▸ alpha/');
  expect(view.key('a')).toBe('consumed');
  expect(calls).toEqual([{ paths: [join(dirA, 'note.txt'), join(dirA, 'plan.md')], source: 'files' }]);
  expect(view.render({ w: 40, h: 8 }, true).map(plain).join('\n')).not.toContain('marked');
});

test('files view: `a` on a folder with nothing marked says so and attaches nothing', () => {
  const calls: unknown[] = [];
  const view = createFileExplorerView({ changed: () => {}, home: root, attach: (paths) => { calls.push(paths); return true; } });
  view.cwdChange!({ dir: dirA, host: '' });
  view.key('a');
  expect(calls).toEqual([]);
  expect(view.render({ w: 60, h: 8 }, true).map(plain).at(-1)).toBe(' Nothing to attach — mark files with Space');
});

test('obsidian view: the fixed vault (no tab following), a note opens read-only, e/n point to the popup, `a` attaches the note', () => {
  const calls: { paths: readonly string[]; source: string }[] = [];
  const view = createObsidianView({ changed: () => {}, home: root, vault: () => vault, attach: (paths, source) => { calls.push({ paths, source }); return true; } });
  expect(view.cwdChange).toBeUndefined();
  let shown = view.render({ w: 50, h: 8 }, true).map(plain).join('\n');
  expect(shown).toContain('▸ daily/');
  expect(shown).toContain('ideas');
  view.key('j');
  view.key('\r');
  shown = view.render({ w: 50, h: 8 }, true).map(plain).join('\n');
  expect(shown).toContain('side panel first');
  view.key('e');
  expect(view.render({ w: 80, h: 8 }, true).map(plain).at(-1)).toContain('Editing is in the Obsidian popup (ctrl+b o)');
  view.key('a');
  expect(calls).toEqual([{ paths: ['ideas.md'], source: 'obsidian' }]);
  expect(view.key('\u001b')).toBe('pass');
});

function harness(kind: string) {
  const listing = JSON.stringify({ workspaces: [], tabs: [], panes: [
    { address: 'w1/t1/p1', workspace: 'name-w1', pane: 'p1', title: 'chat', state: 'idle', cwd: dirA, kind },
  ] });
  const requests: ElsRequest[] = [];
  const writes: string[] = [];
  const app = createAttachApp({
    request: async (request): Promise<ElsResult> => {
      requests.push(request);
      if (request.op === 'ls') return { exitCode: 0, message: listing };
      if (request.op === 'eln-input') return { exitCode: 0, message: JSON.stringify({ ok: true, id: 'in-1', applied: true, attachmentIds: ['a1'] }) };
      return { exitCode: 0, message: '' };
    },
    attach: (_pane, _size, _handlers: AttachHandlers): Attached => ({ input: () => {}, resize: () => {}, scroll: () => {}, detach: () => {} }),
    write: (text) => { writes.push(text); },
    size: () => ({ cols: 160, rows: 24 }),
    cwd: root,
    env: {},
    setInterval: () => 0,
    clearInterval: () => {},
    pollMs: 60_000,
    chatCommand: ['elanous'],
    memory: { load: () => ({}), save: () => {} },
    vault: () => vault,
  });
  return { app, requests, screen: () => plain(writes.at(-1) ?? '') };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test('app: an eln tab gets the marked file through its input API (ELN-INPUT-API · pane named, no text typed); the status says so', async () => {
  const h = harness('eln');
  await h.app.start('p1');
  h.app.key('\u0002F');
  h.app.key('j');                                                // alpha/ → note.txt
  h.app.key('a');
  await settle();
  expect(h.requests.filter((one) => one.op === 'eln-input') as ElsRequest[]).toEqual([{ op: 'eln-input', action: 'attach', paths: [join(dirA, 'note.txt')], pane: 'p1', source: 'files' } as ElsRequest]);
  expect(h.screen()).toContain('Attached 1 file to chat');
});

test('app: a codex / claude tab is told «Attach works with eln tabs only» and nothing is sent', async () => {
  const h = harness('codex');
  await h.app.start('p1');
  h.app.key('\u0002F');
  h.app.key('j');
  h.app.key('a');
  await settle();
  expect(h.requests.filter((one) => one.op === 'eln-input' || one.op === 'eln-attach')).toEqual([]);
  expect(h.screen()).toContain('Attach works with eln tabs only');
});

test('app: ctrl+b O shows the Obsidian view; ctrl+b E cycles shell → files → obsidian → sim', async () => {
  const h = harness('eln');
  await h.app.start('p1');
  h.app.key('\u0002O');
  expect(h.screen()).toContain('ideas');
  expect(h.screen()).toContain('Obsidian has the keys');
  h.app.key('\u0002E');                                          // obsidian → sim (ELAN-SIM-ELS-SURFACE)
  expect(h.screen()).toContain('Sim has the keys');
  h.app.key('\u0002E');                                          // sim → shell (wraps)
  expect(h.screen()).toContain('Shell has the keys');
  h.app.key('\u0002E');
  expect(h.screen()).toContain('Files has the keys');
});
