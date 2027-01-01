import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { filesTidyWith, type TidyDeps, type TidyInput } from './files-tidy.js';

let home = '', box = '', deps: TidyDeps;
const day = new Date('2026-12-15T12:00:00Z');
const put = (path: string, text = path) => { const full = join(box, path); mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, text); utimesSync(full, day, day); return full; };
const tree = (dir = box, at = ''): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(item => item.isDirectory() ? tree(join(dir, item.name), `${at}${item.name}/`) : [at + item.name]).sort();
const act = (action: string, input: Partial<TidyInput> = {}): any => filesTidyWith(deps, { path: box, ...input }, action);
const tidy = (input: Partial<TidyInput> = {}) => act('files.tidy', { planId: act('files.tidy-plan').planId, ...input });

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'tidy-'))); box = join(home, 'Downloads'); mkdirSync(box);
  deps = { home, stateDir: join(home, 'state'), platform: process.platform, attributes: () => new Map(), hashUpTo: 1024 * 1024 };
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test('folders are never opened: a program, a project and an album stay whole', () => {
  for (const path of ['tool/app.exe', 'tool/lib/a.dll', 'site/.git/HEAD', 'site/index.html', 'Trip/1.jpg']) put(path);
  put('report.pdf');
  const before = tree().filter(path => path.includes('/'));
  const plan = act('files.tidy-plan');
  expect(plan.files.map((file: any) => file.name)).toEqual(['report.pdf']);
  expect(plan.stays.folders).toEqual({ count: 3, names: ['site', 'tool', 'Trip'] });
  expect(tidy().count).toBe(1);
  expect(tree()).toEqual([...before, 'Documents/2026-12/report.pdf'].sort());
});

test('unfinished downloads, hidden and system files, shortcuts and links stay, each with its reason', () => {
  for (const name of ['a.crdownload', 'b.part', 'c.download', 'd.tmp', 'film.mp4', 'film.mp4.part', 'desktop.ini', 'Thumbs.db', '.hidden', '~$letter.docx', 'App.lnk', 'site.url', 'secret.txt', 'cloud.pdf', 'ok.txt']) put(name);
  symlinkSync(join(home, 'elsewhere'), join(box, 'link'));
  deps.attributes = () => new Map([['secret.txt', 0x22], ['cloud.pdf', 0x400020], ['ok.txt', 0x20]]);
  const { files, stays } = act('files.tidy-plan');
  expect(files.map((file: any) => file.name)).toEqual(['ok.txt']);
  const why = Object.fromEntries(stays.files.map((file: any) => [file.name, file.reason]));
  expect(why).toEqual({ 'a.crdownload': 'unfinished download', 'b.part': 'unfinished download', 'c.download': 'unfinished download', 'd.tmp': 'unfinished download', 'film.mp4': 'unfinished download', 'film.mp4.part': 'unfinished download',
    'desktop.ini': 'hidden or system file', 'Thumbs.db': 'hidden or system file', '.hidden': 'hidden or system file', '~$letter.docx': 'hidden or system file', 'secret.txt': 'hidden or system file',
    'App.lnk': 'shortcut or link', 'site.url': 'shortcut or link', link: 'shortcut or link', 'cloud.pdf': 'not on this computer yet' });
});

test('a second tidy leaves what is in its place and renames nothing', () => {
  put('a.txt'); tidy();
  expect(act('files.tidy-plan').count).toBe(0);
  put('a.txt', 'another');
  tidy();
  expect(tree()).toEqual(['Documents/2026-12/a (2).txt', 'Documents/2026-12/a.txt']);
});

test('a film of 3 GB and a folder nobody may read do not end the plan; duplicates are found by content', () => {
  truncateSync(put('film.mp4'), 3 * 1024 ** 3); truncateSync(put('copy.mp4'), 3 * 1024 ** 3);
  put('one.txt', 'same'); put('two.txt', 'same'); put('six.txt', 'othr');
  mkdirSync(join(box, 'closed')); chmodSync(join(box, 'closed'), 0);
  try {
    const plan = act('files.tidy-plan');
    expect(plan.count).toBe(5);
    expect(plan.files.filter((file: any) => file.duplicate).map((file: any) => file.name).sort()).toEqual(['one.txt', 'two.txt']);
  } finally { chmodSync(join(box, 'closed'), 0o700); }
});

test('only the written plan is moved: a made-up id, another folder, a file from outside and a used plan move nothing', () => {
  const secret = join(home, 'secret.txt'); writeFileSync(secret, 'mine');
  put('a.txt'); put('b.txt'); put('tool/app.exe');
  const { planId } = act('files.tidy-plan');
  expect(() => act('files.tidy', { planId: 'a'.repeat(64) })).toThrow('not known here');
  expect(() => act('files.tidy', { planId: '../../x' })).toThrow('does not name');
  mkdirSync(join(home, 'Other'));
  expect(() => act('files.tidy', { planId, path: join(home, 'Other') })).toThrow('another folder');
  const forged = { path: secret, destination: join(box, 'x.txt') }, inner = { path: join(box, 'tool', 'app.exe'), destination: join(box, 'x.exe') };
  const done = act('files.tidy', { planId, files: [forged, inner, { path: join(box, 'a.txt'), destination: join(home, 'out.txt') }] as any });
  expect(done.moved).toEqual([{ from: join(box, 'a.txt'), to: join(box, 'Documents/2026-12/a.txt') }]);
  expect(done.skipped).toEqual([forged, inner].map(({ path }) => ({ path, reason: 'not in the shown plan' })));
  expect(tree()).toEqual(['Documents/2026-12/a.txt', 'b.txt', 'tool/app.exe']);
  expect(() => act('files.tidy', { planId })).toThrow('already carried out');
});

test('a file changed or gone after the plan is left alone and named', () => {
  put('a.txt'); put('b.txt'); put('c.txt');
  const { planId } = act('files.tidy-plan');
  writeFileSync(join(box, 'a.txt'), 'new words'); rmSync(join(box, 'b.txt'));
  const done = act('files.tidy', { planId });
  expect(done.skipped).toEqual([{ path: join(box, 'a.txt'), reason: 'changed since the plan' }, { path: join(box, 'b.txt'), reason: 'no longer there' }]);
  expect(done.count).toBe(1);
});

test('two tidies in a row: each undo takes back one, and the folders a tidy made go again', () => {
  put('a.txt'); tidy(); put('b.jpg'); tidy();
  expect(act('files.tidy-undo')).toEqual({ restored: [join(box, 'b.jpg')], unsafe: [], earlier: 1 });
  expect(tree()).toEqual(['Documents/2026-12/a.txt', 'b.jpg']);
  expect(act('files.tidy-undo')).toEqual({ restored: [join(box, 'a.txt')], unsafe: [], earlier: 0 });
  expect(readdirSync(box).sort()).toEqual(['a.txt', 'b.jpg']);
  expect(act('files.tidy-undo').unsafe).toEqual([{ path: box, reason: 'there is no tidy to take back' }]);
});

test('undo says what it could not put back; a taken place can be tried again and does not block the tidy before', () => {
  put('old.txt'); tidy();
  put('a.txt', 'first'); put('b.txt'); put('c.txt'); tidy();
  const at = (name: string) => join(box, 'Documents/2026-12', name);
  put('a.txt', 'second'); writeFileSync(at('b.txt'), 'worked on');
  const first = act('files.tidy-undo');
  expect(first.restored).toEqual([join(box, 'c.txt')]);
  expect(first.unsafe).toEqual([{ path: at('b.txt'), reason: 'changed since it was moved' }, { path: at('a.txt'), reason: 'another file has its old place' }]);
  const second = act('files.tidy-undo');
  expect(second.restored).toEqual([join(box, 'old.txt')]);
  expect(second.unsafe).toEqual([{ path: at('a.txt'), reason: 'another file has its old place' }]);
  rmSync(join(box, 'a.txt'));
  expect(act('files.tidy-undo').restored).toEqual([join(box, 'a.txt')]);
  expect(readFileSync(join(box, 'a.txt'), 'utf8')).toBe('first');
  expect(readFileSync(at('b.txt'), 'utf8')).toBe('worked on');
});

test('a power cut in the middle: the undo takes back what was moved, and the lock of the dead program is taken over', () => {
  put('a.txt'); put('b.txt'); tidy();
  const dir = join(deps.stateDir, 'moves'), record = join(dir, readdirSync(dir)[0]!);
  // b was written down and never moved, and the last line is torn
  rmSync(join(box, 'Documents/2026-12/b.txt')); put('b.txt');
  writeFileSync(record, readFileSync(record, 'utf8') + '{"move":{"fr');
  const ended = Bun.spawnSync([process.execPath, '-e', '']).pid;
  writeFileSync(join(deps.stateDir, 'running'), String(ended));
  expect(act('files.tidy-undo')).toEqual({ restored: [join(box, 'a.txt')], unsafe: [], earlier: 0 });
  writeFileSync(join(deps.stateDir, 'running'), String(process.pid));
  expect(() => act('files.tidy-undo')).toThrow('already running');
});

test('only a folder inside the own home: not the home, a drive, a program folder, a project, or a link that leads out', () => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'tidy-out-')));
  try {
    symlinkSync(outside, join(home, 'Linked')); mkdirSync(join(home, '.config')); mkdirSync(join(home, 'AppData', 'Local'), { recursive: true });
    mkdirSync(join(home, 'OneDrive - Lab', 'Docs'), { recursive: true }); mkdirSync(join(home, 'code', '.git'), { recursive: true });
    for (const path of ['/', home, outside, join(home, 'Linked'), join(box, '..'), dirname(home)]) expect(() => act('files.tidy-plan', { path })).toThrow('only a folder inside the home folder');
    for (const path of ['.config', 'AppData/Local']) expect(() => act('files.tidy-plan', { path: join(home, path) })).toThrow('belongs to programs');
    expect(() => act('files.tidy-plan', { path: join(home, 'OneDrive - Lab', 'Docs') })).toThrow('OneDrive');
    expect(() => act('files.tidy-plan', { path: join(home, 'code') })).toThrow('is a project');
    expect(() => act('files.tidy-plan', { path: join(home, 'gone') })).toThrow('can be opened');
  } finally { rmSync(outside, { recursive: true, force: true }); }
});

test('a kind folder that leads out of the chosen folder gets nothing', () => {
  put('a.txt'); const outside = join(home, 'Away'); mkdirSync(outside); symlinkSync(outside, join(box, 'Documents'));
  const done = tidy();
  expect(done.count).toBe(0); expect(done.skipped[0].reason).toContain('leads to another place'); expect(readdirSync(outside)).toEqual([]);
  expect(existsSync(join(box, 'a.txt'))).toBe(true); expect(act('files.tidy-undo').restored).toEqual([]);
});
