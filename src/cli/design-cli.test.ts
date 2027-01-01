// DESIGN-FREE-CANVAS — a conversation draws: the command → the real board door → the project's file, and the same words on another computer.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { handleDesignBoards, type DesignBoardsRouteDeps } from '../nexus/api/design-boards.js';
import { registerDesignCommands, remoteLine } from './design-cli.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function desk(answers: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), 'design-cli-')); roots.push(root);
  let second = 0;
  const deps: Partial<DesignBoardsRouteDeps> = { resolveRepository: () => ({ repoRoot: root, repoSource: 'project' }), now: () => new Date(Date.UTC(2026, 11, 28) + ++second * 1000).toISOString(), newId: () => 'app-icon', askEdit: async (_s, user) => { asked.push(user); return answers.shift() ?? ''; } };
  const asked: string[] = [], lines: string[] = [], wrong: string[] = [], shown: string[] = [], sent: Array<{ on: string; args: readonly string[]; input: string | undefined }> = [];
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await handleDesignBoards(new Request(`http://x${path}`, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }), path.split('?')[0]!, deps);
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const run = async (args: string[], input = '') => {
    const program = new Command().exitOverride();
    registerDesignCommands(program, { call, stdin: () => input, out: (l) => lines.push(l), fail: (l) => wrong.push(l), show: async (link) => { shown.push(link); return true; }, remote: async (on, words, given) => { sent.push({ on, args: words, input: given }); return 0; } });
    await program.parseAsync(['node', 'eln', 'design', ...args]);
  };
  return { root, asked, lines, wrong, shown, sent, call, run };
}

const STEPS = JSON.stringify([{ op: 'add-frame', id: 'one', title: '해돋이', width: 512, height: 512, layers: [{ id: 'mark', svg: '<svg viewBox="0 0 24 24"><path d="M0 0L24 0L24 24Z" fill="#e95047"/></svg>', at: { x: 56, y: 56, w: 400 } }] }]);

test('a new board, drafts from a file, words, undo, and an open page hears of it', async () => {
  const d = desk([JSON.stringify({ say: '두 번째를 만들었습니다.', ops: [{ op: 'copy-frame', frame: 'one', id: 'two', title: '밤' }, { op: 'set-frame', frame: 'two', fill: '#141c42' }] })]);
  await d.run(['new', 'App icon', '--open']);
  expect(d.lines.at(-1)).toBe('app-icon');
  expect(d.shown).toEqual(['elanous://design/app-icon']);
  const file = join(d.root, 'steps.json'); writeFileSync(file, STEPS);
  await d.run(['change', 'app-icon', file]);
  expect(d.lines.at(-1)).toContain('made: one\n');
  const seen = (await d.call('GET', '/v1/design/boards/app-icon')).body.board as { revision: string };
  await d.run(['ask', 'app-icon', '밤 배경으로 하나 더', '--frame', 'one']);
  expect(d.wrong).toEqual([]);
  expect(d.asked[0]).toContain('Selected frame: one');
  expect(d.lines.at(-1)).toContain('두 번째를 만들었습니다.');
  expect(d.lines.at(-1)).toContain('# two · 밤 512x512');
  expect(d.wrong).toEqual([]);
  // the page that shows the board: nothing new = one small answer, a change = the board
  const live = await handleSince(d, seen.revision);
  expect((live.board as { frames: unknown[] }).frames).toHaveLength(2);
  expect(await handleSince(d, (live.board as { revision: string }).revision)).toEqual({ ok: true, unchanged: true });
  await d.run(['undo', 'app-icon']);
  expect(d.lines.at(-1)).not.toContain('# two');
});
const handleSince = async (d: ReturnType<typeof desk>, revision: string) => {
  const path = '/v1/design/boards/app-icon', response = await handleDesignBoards(new Request(`http://x${path}?since=${revision}`), path, { resolveRepository: () => ({ repoRoot: d.root, repoSource: 'project' }) });
  return await response.json() as Record<string, unknown>;
};

test('a refused answer is asked once more with the reason; two wrong ones change nothing', async () => {
  const d = desk(['not json', JSON.stringify({ say: '했습니다', ops: [{ op: 'set-layer', frame: 'one', layer: 'gone' }] })]);
  await d.run(['new', 'x']); await d.run(['change', 'app-icon', '-'], STEPS);
  await d.run(['ask', 'app-icon', '바꿔']);
  expect(d.asked[1]).toContain('it was not one JSON object');
  expect(d.wrong).toEqual(['There is no layer gone in one']);
});

test('--on sends the same words to a named computer and refuses an option or shell text as a name', async () => {
  const d = desk();
  await d.run(['change', 'app-icon', '-', '--on', 'mbpo', '--open'], STEPS);
  expect(d.sent).toEqual([{ on: 'mbpo', args: ['change', 'app-icon', '--open'], input: STEPS }]);
  await d.run(['ask', 'app-icon', "it's $(id)", '--on', 'mba']);
  expect(d.sent[1]!.args).toEqual(['ask', 'app-icon', "it's $(id)"]);
  const out = Bun.spawnSync(['/bin/sh', '-c', remoteLine(["it's $(id)", '`x`']).replace('exec "$SHELL" -lc', 'exec /bin/sh -c').replace('eln design', 'printf "%s|"')]);
  expect(out.stdout.toString()).toBe("it's $(id)|`x`|");
  for (const name of ['-oProxyCommand=x', 'a b', 'a;b', '$(x)']) await d.run(['ls', `--on=${name}`]);
  expect(d.sent).toHaveLength(2); // 출처: 내부 문서 `ELANOUS-DESIGN` §3 only a listed name is reached
  expect(d.wrong).toHaveLength(4); // 출처: 내부 문서 `ELANOUS-DESIGN` §3
});

test('a web link is made, listed and ended; the key stands only in the answer', async () => {
  const { Command } = await import('commander'), { mkdtempSync, readFileSync, rmSync } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'design-link-cli-')), said: string[] = [], wrong: string[] = [];
  const go = async (...args: string[]): Promise<void> => {
    const program = new Command();
    registerDesignCommands(program, { linkDir: dir, webBase: async () => 'https://hq.net.ts.net:31415', out: (l) => said.push(l), fail: (l) => wrong.push(l),
      call: async () => ({ status: 200, body: { ok: true, repoRoot: '/work', boards: [{ id: 'icon' }] } }) });
    await program.parseAsync(['design', ...args], { from: 'user' });
  };
  try {
    await go('link', 'icon', '--days', '3', '--look-only');
    expect(said[0]).toMatch(/^https:\/\/hq\.net\.ts\.net:31415\/design-link\/edl_[\w-]{43}$/);
    expect(readFileSync(join(dir, 'design-links.json'), 'utf8')).not.toContain(said[0]!.split('/').at(-1)!);
    const id = said[1]!.split(' ').at(-1)!;
    await go('links');
    expect(said[2]).toContain(`${id}  icon  look only`);
    await go('unlink', id);
    await go('links');
    expect(said.slice(3)).toEqual(['ended']);
    await go('link', 'nowhere');
    await go('link', '--days', '90');
    await go('link', 'icon', '--docs');
    expect(wrong).toHaveLength(3);
    said.length = 0;
    await go('link');
    expect(said[2]).toContain('문서도 함께 보이기: off');
    await go('link', '--docs');
    expect(said[5]).toContain('문서 포함');
    said.length = 0;
    await go('links');
    expect(said.map((line) => line.includes('문서 포함'))).toEqual([false, true]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('sync gives the folder of the app and the sign-in from standard input, and never prints it', async () => {
  const said: string[] = [], given: unknown[] = [], program = new Command();
  registerDesignCommands(program, { stdin: () => 'eds_made_up\n', out: (l) => said.push(l), call: async () => ({ status: 200, body: { ok: true, repoRoot: '/made/up', reason: null } }),
    sync: async (options) => { given.push(options); return { state: 'synced', sent: 1, received: 0, kept: [] }; } });
  await program.parseAsync(['design', 'sync', '--session-stdin', '--json'], { from: 'user' });
  expect(given).toEqual([{ into: '/made/up', session: 'eds_made_up' }]);
  expect(said).toEqual(['{"ok":true,"state":"synced","sent":1,"received":0,"kept":[]}']);
});

test('verify-screen sends a frame recipe locally or forwards it over ssh', async () => {
  const d = desk();
  const recipe = JSON.stringify({ id: 'review', url: 'https://preview.invalid/', frameId: 'other' });
  await d.run(['verify-screen', 'app-icon', 'one', 'run-1', '--on', 'laptop'], recipe);
  expect(d.sent).toEqual([{ on: 'laptop', args: ['verify-screen', 'app-icon', 'one', 'run-1'], input: recipe }]);
  await d.run(['verify-screen', 'app-icon', 'one', 'run-1'], '[]');
  expect(d.wrong.at(-1)).toContain('JSON object');
});

test('put brings pictures of this computer into a frame or as frames of their own, also onto the other computer', async () => {
  const d = desk(), { default: sharp } = await import('sharp');
  await d.run(['new', 'x']); await d.run(['change', 'app-icon', '-'], STEPS);
  const file = async (name: string, width: number, height: number) => { const path = join(d.root, name); writeFileSync(path, await sharp({ create: { width, height, channels: 3, background: '#336699' } }).png().toBuffer()); return path; };
  const a = await file('바다.png', 300, 200), b = await file('산.png', 100, 200);
  await d.run(['put', 'app-icon', a, b, '--frame', 'one']);
  await d.run(['put', 'app-icon', a]);
  expect(d.wrong).toEqual([]);
  const board = (await d.call('GET', '/v1/design/boards/app-icon')).body.board as { frames: { title: string; width: number; layers: { name: string; kind: string }[] }[] };
  expect(board.frames[0]!.layers.map((l) => l.name)).toEqual(['Drawing', '바다', '산']);
  expect([board.frames[1]!.title, board.frames[1]!.width, board.frames[1]!.layers[0]!.kind]).toEqual(['바다', 300, 'image']);
  await d.run(['put', 'app-icon', a, '--on', 'mba']);
  expect(d.sent[0]!.args).toEqual(['put', 'app-icon', '-']);
  expect((JSON.parse(d.sent[0]!.input!) as { name: string }[])[0]!.name).toBe('바다.png');
  await d.run(['put', 'app-icon', a, '--frame', 'gone']); await d.run(['put', 'app-icon', join(d.root, 'none.png')]);
  expect(d.wrong[0]).toBe('There is no frame gone'); expect(d.wrong[1]).toContain('there is no such file');
});

test('put brings a written file, change follows a document of the project, see names it without its words', async () => {
  const d = desk(); await d.run(['new', 'Trip']);
  const file = join(d.root, 'plan.md'); writeFileSync(file, '# Plan\n\nonly-in-the-file\n');
  await d.run(['put', 'app-icon', file]);
  expect(d.wrong).toEqual([]);
  expect(d.lines.at(-1)).toContain('markdown docs/embeds/plan.md');
  expect(d.lines.at(-1)).not.toContain('only-in-the-file');
  const made = /^made: (\S+)/mu.exec(d.lines.at(-1)!)![1];
  await d.run(['change', 'app-icon', '-'], JSON.stringify([{ op: 'add-embed', frame: made, id: 'again', embed: { kind: 'markdown', doc: '../plan.md' } }]));
  expect(d.wrong.at(-1)).toContain('outside the project folder');
});

test('docs goal selects requirements and reports unknown ids', async () => {
  const d = desk();
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(d.root, 'docs'));
  writeFileSync(join(d.root, 'docs', 'requirements.md'), '### REQ-1 First\n\nDo the first.\n\n### REQ-2 Second\n\nDo the second.\n\n### REQ-3 Third\n\nDo the third.\n');
  await d.run(['docs', 'goal', 'REQ-1', 'REQ-2', '--project', d.root]);
  expect(d.wrong).toEqual([]);
  expect(d.lines.at(-1)).toContain('Do the first.');
  expect(d.lines.at(-1)).toContain('Do the second.');
  expect(d.lines.at(-1)).not.toContain('REQ-3');
  await d.run(['docs', 'goal', 'REQ-999', '--project', d.root]);
  expect(d.wrong.at(-1)).toContain('REQ-999');
  await d.run(['docs', 'goal', 'REQ-1', 'REQ-2', '--project', d.root, '--on', 'mba']);
  expect(d.sent.at(-1)?.args).toEqual(['docs', 'goal', 'REQ-1', 'REQ-2', '--project', d.root]);
});
