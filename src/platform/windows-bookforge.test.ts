// The first book on a Windows PC: what is fetched, from where, and what a cancel or a dead line leaves behind.
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bookforgeImports, bookforgeOnWindows, bookforgeRun, type BookforgeRun } from './windows-bookforge.js';
import { runBoundedBookforgeProcess } from '../graph-runner/capability-providers/bookforge-app-docs.js';
import { resolvePython } from '../python/resolve-python.js';
import { REPO_ROOT } from '../python/resolve-python.js';

const python = 'C:\\elanous\\python.exe';
const zipBytes = Buffer.from('a made-up Typst zip');
const policyText = readFileSync(join(REPO_ROOT, 'graphs/policies/bookforge-windows.yaml'), 'utf8');
/** The shipped policy with the digest of the made-up zip: the URL, the list of packages and every other value are the real ones. */
const read = (file: string) => file.endsWith('bookforge-windows.yaml')
  ? policyText.replace(/sha256: [a-f0-9]{64}/, `sha256: ${createHash('sha256').update(zipBytes).digest('hex')}`) : readFileSync(file, 'utf8');

function pc(o: { zip?: Buffer; offline?: boolean; pymupdf?: boolean; cancelAt?: string; typstNeeds?: string; pythonHome?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'win-book-'));
  const calls: string[][] = [], said: string[] = [], stop = new AbortController();
  const starts: string[] = [];
  const run: BookforgeRun = async (command, args, env) => {
    // Typst starts at once, or (o.typstNeeds) only when that folder is on the child's search path, as on a fresh Windows 11.
    if (command.endsWith('typst.exe') && args[0] === '--version') { starts.push(env.Path ?? ''); return { code: !o.typstNeeds || (env.Path ?? '').split(';').includes(o.typstNeeds) ? 0 : -1073741515, aborted: false }; }
    if (command === python && args[0] === '-I' && args.at(-1)!.endsWith('python-home.txt')) { if (o.pythonHome) writeFileSync(args.at(-1)!, o.pythonHome); return { code: 0, aborted: false }; }
    calls.push([command, ...args]);
    if (o.cancelAt === command) { stop.abort(); return { code: null, aborted: true }; }
    if (command === 'curl.exe') { if (o.offline) return { code: 6, aborted: false }; writeFileSync(args[args.indexOf('-o') + 1]!, o.zip ?? zipBytes); }
    if (command === 'tar.exe') { const out = join(args[args.indexOf('-C') + 1]!, 'typst-x86_64-pc-windows-msvc'); mkdirSync(out); writeFileSync(join(out, 'typst.exe'), ''); }
    if (command === python) { const out = args[args.indexOf('--target') + 1]!; mkdirSync(join(out, 'markdown_it'), { recursive: true }); }
    return { code: 0, aborted: false };
  };
  const host = { home, env: { Path: 'C:\\Windows' }, signal: stop.signal, say: (line: string) => { said.push(line); }, run, which: () => null,
    imports: async (_python: string, module: string) => module === 'pymupdf' ? !!o.pymupdf : existsSync(join(home, '.local/share/elanous/bookforge')) && readdirSync(join(home, '.local/share/elanous/bookforge')).some(name => name.startsWith('site-')),
    readPolicy: read, locale: 'ko-KR' };
  const base = join(home, '.local/share/elanous/bookforge');
  return { home, calls, said, host, base, starts, left: () => existsSync(base) ? readdirSync(base).sort() : [], end: () => rmSync(home, { recursive: true, force: true }) };
}

test('the first book fetches Typst and the pinned package once, says one line with the size, and the second book fetches nothing', async () => {
  const w = pc();
  try {
    const first = await bookforgeOnWindows(python, w.host);
    expect(first).toMatchObject({ ok: true, checked: false, env: { BOOKFORGE_GATE: 'off', PYTHONUTF8: '1' } });
    if (!first.ok) throw new Error(first.why);
    // the size is that of our own two fetches, both pinned by digest: 22,463,684 + 110,160 bytes
    expect(w.said).toEqual(['책 만들기 준비 중 · 약 23 MB', 'Typst 받는 중…', 'markdown-it-py 받는 중…']);
    // connecting is bounded, the download itself is not: a slow line still finishes
    expect(w.calls[0]!.slice(w.calls[0]!.indexOf('--connect-timeout'), w.calls[0]!.indexOf('--connect-timeout') + 2)).toEqual(['--connect-timeout', '10']);
    expect(w.calls[0]).not.toContain('--max-time');
    expect(w.calls.map(call => call[0])).toEqual(['curl.exe', 'tar.exe', python]);
    expect(w.calls[0]).toContain('https://github.com/typst/typst/releases/download/v0.15.1/typst-x86_64-pc-windows-msvc.zip');
    const pip = w.calls[2]!;
    for (const flag of ['--no-deps', '--require-hashes', '--only-binary=:all:']) expect(pip).toContain(flag);
    expect(pip[pip.indexOf('-r') + 1]).toBe(join(REPO_ROOT, 'skills/bookforge/requirements-windows.txt'));
    // Elanous' folder only; the person's search path is extended for the child alone.
    expect(w.left().map(name => name.replace(/-[a-f0-9]{12}$/, ''))).toEqual(['site', 'typst-0.15.1']);
    expect(first.env.Path).toBe(`${join(w.base, 'typst-0.15.1')};C:\\Windows`);
    expect(first.env.PYTHONPATH).toBe(join(w.base, w.left()[0]!));
    const again = await bookforgeOnWindows(python, w.host);
    expect(again.ok).toBe(true);
    expect(w.calls).toHaveLength(3);
    expect(w.said).toHaveLength(3);
  } finally { w.end(); }
});

test('every line of the shipped package list is pinned and hashed, and PyMuPDF is not in it', () => {
  const lines = readFileSync(join(REPO_ROOT, 'skills/bookforge/requirements-windows.txt'), 'utf8').split('\n').filter(line => line.trim() && !line.startsWith('#'));
  expect(lines.map(line => line.split('==')[0])).toEqual(['markdown-it-py', 'mdurl']);
  for (const line of lines) expect(line).toMatch(/^[a-z-]+==[\d.]+ --hash=sha256:[a-f0-9]{64}$/);
  expect(policyText).toMatch(/sha256: 19ce3551153c2fe7ee9fa2f95208310c8f4d3209fedb699e0333faf8913f6736/);
});

test('no internet: the sentence names the piece, nothing is left in place, and the next try starts anew', async () => {
  const w = pc({ offline: true });
  try {
    expect(await bookforgeOnWindows(python, w.host)).toEqual({ ok: false,
      why: '책 만들기에 필요한 Typst을(를) 받지 못했어요. 인터넷 연결을 확인하고 다시 해 주세요. 엘라누스의 다른 기능은 그대로 쓸 수 있어요.' });
    expect(w.left()).toEqual([]);
    expect(w.calls.map(call => call[0])).toEqual(['curl.exe']);
  } finally { w.end(); }
});

test('a zip with another digest is refused before it is unpacked', async () => {
  const w = pc({ zip: Buffer.from('something else') });
  try {
    const answer = await bookforgeOnWindows(python, w.host);
    expect(answer.ok).toBe(false);
    expect(w.calls.map(call => call[0])).toEqual(['curl.exe']);
    expect(w.left()).toEqual([]);
  } finally { w.end(); }
});

test('cancel during the fetch says so, leaves no staging folder, and a later book fetches again', async () => {
  const w = pc({ cancelAt: 'curl.exe' });
  try {
    expect(await bookforgeOnWindows(python, w.host)).toEqual({ ok: false, why: '책 만들기 준비를 멈췄어요. 다시 하면 처음부터 받아요.' });
    expect(w.left()).toEqual([]);
    const next = pc();
    try { expect((await bookforgeOnWindows(python, { ...next.host })).ok).toBe(true); } finally { next.end(); }
  } finally { w.end(); }
});

test('where the person has PyMuPDF the gate stays on', async () => {
  const w = pc({ pymupdf: true });
  try {
    const answer = await bookforgeOnWindows(python, w.host);
    expect(answer).toMatchObject({ ok: true, checked: true });
    if (answer.ok) expect(answer.env.BOOKFORGE_GATE).toBeUndefined();
  } finally { w.end(); }
});

// DIRECTOR 12-30: the check runs Python with -I, which ignores PYTHONPATH. Does the renderer, started without -I, see our folder?
// A real Python answers both, with a module that exists nowhere else.
test('a real Python: the check finds a module in our folder, and the renderer started as a book starts it imports it', async () => {
  const python = resolvePython()?.path ?? Bun.which('python3');
  if (!python) throw new Error('this machine has no Python to ask');
  const site = mkdtempSync(join(tmpdir(), 'win-book-site-'));
  try {
    writeFileSync(join(site, 'elanous_book_piece.py'), 'WHERE = __file__\n');
    const env = { ...process.env, PYTHONPATH: site, PYTHONUTF8: '1' };
    const imports = bookforgeImports(bookforgeRun);
    expect(await imports(python, 'elanous_book_piece', env)).toBe(true);
    expect(await imports(python, 'elanous_book_piece', { ...process.env, PYTHONPATH: '' })).toBe(false);
    const renderer = await runBoundedBookforgeProcess(python, ['-c', 'import elanous_book_piece, subprocess, sys\nprint(elanous_book_piece.WHERE)\nprint(subprocess.run([sys.executable, "-c", "import elanous_book_piece; print(1)"], capture_output=True, text=True).stdout.strip())'], undefined, 30_000, env);
    // the renderer and the script it starts in turn (build.py is started this way) both see the folder
    expect(renderer.stdout.trim().split('\n')).toEqual([join(site, 'elanous_book_piece.py'), '1']);
    const without = await runBoundedBookforgeProcess(python, ['-c', 'import elanous_book_piece'], undefined, 30_000, { ...process.env, PYTHONPATH: '' });
    expect(without.status).not.toBe(0);
  } finally { rmSync(site, { recursive: true, force: true }); }
}, 60_000);

// a4f0, 12-30, a clean Windows 11: the fetched typst.exe ended with 0xC0000135 (vcruntime140.dll is not on that Windows) and the
// person read a wrong sentence about the Typst version. Our own Python folder holds that file.
test('Typst that cannot start alone starts with our Python\'s folder last on the path; the person\'s own path stays in front', async () => {
  const home = 'C:\\Users\\a\\.local\\share\\elanous\\python\\cpython\\cpython-3.12.12-windows-x86_64-none';
  const w = pc({ typstNeeds: home, pythonHome: home });
  try {
    const ready = await bookforgeOnWindows(python, w.host);
    if (!ready.ok) throw new Error(ready.why);
    expect(ready.env.Path).toBe(`${join(w.base, 'typst-0.15.1')};C:\\Windows;${home}`);
    expect(w.starts).toHaveLength(2);
    expect(w.calls.map(call => call[0])).toEqual(['curl.exe', 'tar.exe', python]);
  } finally { w.end(); }
});

test('Typst that does not start at all: the person reads that, and no book is started', async () => {
  for (const pythonHome of ['C:\\somewhere\\else', '', 'C:\\a;C:\\b']) {
    const w = pc({ typstNeeds: 'C:\\never', pythonHome });
    try {
      expect(await bookforgeOnWindows(python, w.host)).toEqual({ ok: false, why: '이 컴퓨터에서 책을 조판하는 프로그램(Typst)이 시작되지 않았어요. 책 만들기는 아직 쓸 수 없어요. 엘라누스의 다른 기능은 그대로 쓸 수 있어요.' });
    } finally { w.end(); }
  }
});
