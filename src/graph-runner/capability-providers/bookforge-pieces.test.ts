// 출처: 12-30 a clean Windows 11 (x64), `elan tool probe --json` → bookforge «Executable not found in $PATH: "python3"».
import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BOOK_NOT_CHECKED, BOOK_PICTURES_MISSING, bookforgeMissingLine, bookforgeStart } from './bookforge-pieces.js';
import { bookforgePdfResult, createBookforgePdfRegistry, manuscriptPictures, probeBookforgePdf } from './bookforge-app-docs.js';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';

const venv = 'C:\\Users\\u\\.local\\share\\elanous\\python\\venv\\Scripts\\python.exe';
const win = { platform: 'win32' as const, python: () => venv, locale: 'en' };

test('Mac and Linux start the renderer as before and ask Windows nothing', async () => {
  for (const platform of ['darwin', 'linux'] as const) {
    expect(await bookforgeStart(['-c', 'find'], { platform, python: () => { throw new Error('not asked'); } },
      async () => { throw new Error('not asked'); })).toEqual({ command: 'python3', lead: ['-c', 'find'] });
  }
});

test('Windows without Elanous\' Python says so and fetches nothing; the name python3 is never started', async () => {
  let asked = 0;
  const start = await bookforgeStart(['-c', 'find'], { ...win, python: () => null }, async () => { asked++; return { ok: false, why: '' }; });
  expect(start).toEqual({ why: bookforgeMissingLine(['Python'], 'en') });
  expect(asked).toBe(0);
  expect(bookforgeMissingLine(['Python'], 'ko-KR')).toBe('이 컴퓨터에는 책 만들기에 필요한 것이 아직 없어요: Python. 엘라누스의 다른 기능은 그대로 쓸 수 있어요.');
});

test('Windows starts Elanous\' own Python with what the first book brought, or gives its sentence', async () => {
  const env = { BOOKFORGE_GATE: 'off' };
  expect(await bookforgeStart(['-c', 'find'], win, async python => { expect(python).toBe(venv); return { ok: true, env, checked: false }; }))
    .toEqual({ command: venv, lead: [], env });
  expect(await bookforgeStart(['-c', 'find'], win, async () => ({ ok: false, why: 'no internet' }))).toEqual({ why: 'no internet' });
});

test('the tool check on Windows is ready when Elanous\' Python is there, and starts no program', async () => {
  expect(await probeBookforgePdf(win)).toBeNull();
  expect(await probeBookforgePdf({ ...win, python: () => null })).toBe(bookforgeMissingLine(['Python'], 'en'));
});

test('a book made without the gate is its own state: delivered, neither ok nor a failure', async () => {
  const outDir = join(tmpdir(), 'bookforge-unchecked-out'), book = join(outDir, 'book'), pdf = join(book, 'final', 'book.pdf');
  const made = { ok: false, unchecked: true, pdf, pages: 7, qc_pass: false, gate_report: null, book_dir: book };
  expect(bookforgePdfResult(made)).toEqual(made as never);
  // Not a way round the gate: «unchecked» with ok, with a gate verdict, or without a file is no valid answer.
  for (const bad of [{ ...made, ok: true }, { ...made, qc_pass: true }, { ...made, pdf: null }, { ...made, pages: 0 }, { ...made, unchecked: false }])
    expect(bookforgePdfResult(bad)).toBeUndefined();
  const seen: (NodeJS.ProcessEnv | undefined)[] = [];
  const registry = createBookforgePdfRegistry(tmpdir(), async (_command, _args, _signal, _timeout, env) => {
    seen.push(env); return { status: 1, stdout: JSON.stringify(made), stderr: '', aborted: false };
  }, join(tmpdir(), 'none'), win, async () => ({ ok: true, env: { BOOKFORGE_GATE: 'off' }, checked: false }));
  const answer = await registry.providers[0]!.invoke({ requires: 'bookforge.pdf@1', graphInput: { manuscript: 'relative.md', outDir, style: 'business' } } as never);
  expect(seen).toEqual([{ BOOKFORGE_GATE: 'off' }]);
  expect(answer).toMatchObject({ ok: true, outcome: 'done', result: { ok: false, unchecked: true, pdf, pages: 7, qc_pass: false, why: BOOK_NOT_CHECKED() } });
  expect(BOOK_NOT_CHECKED('ko-KR')).toBe('책을 만들었어요 · 이 컴퓨터에서는 품질 검사를 하지 않았어요');
  expect('error' in answer).toBe(false);
});

test('a refusal of the first-book fetch reaches the person as the book\'s answer and starts no renderer', async () => {
  let started = 0;
  const registry = createBookforgePdfRegistry(tmpdir(), async () => { started++; return { status: 0, stdout: '', stderr: '', aborted: false }; },
    join(tmpdir(), 'none'), win, async () => ({ ok: false, why: 'Could not get Typst' }));
  const outDir = join(tmpdir(), 'bookforge-refused-out');
  const answer = await registry.providers[0]!.invoke({ requires: 'bookforge.pdf@1', graphInput: { manuscript: 'relative.md', outDir, style: 'business' } } as never);
  expect(started).toBe(0);
  expect(answer).toMatchObject({ ok: true, outcome: 'failed', error: 'Could not get Typst', result: { ok: false, pdf: null, why: 'Could not get Typst' } });
});

test('pictures that were not found are named in one sentence beside a made book; other shapes are dropped', () => {
  const made = { ok: true, pdf: '/b/final/book.pdf', pages: 3, qc_pass: true, gate_report: '/b/gate-report.json', book_dir: '/b' };
  expect(bookforgePdfResult(made)).toEqual(made);
  const result = bookforgePdfResult({ ...made, missing_pictures: ['gone.png', 7, '', 'net.png'] });
  expect(result?.missing_pictures).toEqual(['gone.png', 'net.png']);
  expect(result?.note).toBe(BOOK_PICTURES_MISSING(['gone.png', 'net.png']));
  expect(BOOK_PICTURES_MISSING(['gone.png'], 'ko-KR')).toBe('그림 1개를 원고 폴더에서 찾지 못해 빼고 만들었어요: gone.png');
  expect(BOOK_PICTURES_MISSING(['a.png', 'b.png'], 'en-US')).toBe("2 pictures were not found in the manuscript's folder; the book is made without them: a.png, b.png");
  expect(bookforgePdfResult({ ...made, missing_pictures: 'gone.png' })).toEqual(made);
});

// The stored book was given again when only a picture had changed, or when the missing one had been added.
test('a changed picture, or the missing one added, makes a new book; nothing changed gives the stored one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'book-pictures-key-'));
  try {
    const folder = join(root, 'ms'), outDir = join(root, 'out'), book = join(outDir, 'book'), manuscript = join(folder, 'book.md');
    mkdirSync(join(book, 'final'), { recursive: true }); mkdirSync(folder);
    writeFileSync(manuscript, '# One\n\n![a](one.png)\n\n![b](gone.png)\n\n![c][fig]\n\n[fig]: named.png\n');
    writeFileSync(join(folder, 'one.png'), 'first bytes');
    writeFileSync(join(folder, 'named.png'), 'named bytes');
    let renders = 0;
    const registry = createBookforgePdfRegistry(root, async () => {
      renders += 1;
      writeFileSync(join(book, 'final', 'book.pdf'), `%PDF ${renders}`); writeFileSync(join(book, 'gate-report.json'), `{"run":${renders}}`);
      return { status: 0, stderr: '', aborted: false, stdout: JSON.stringify({ ok: true, pdf: join(book, 'final', 'book.pdf'), pages: 3, qc_pass: true,
        gate_report: join(book, 'gate-report.json'), book_dir: book, ...(renders < 3 ? { missing_pictures: ['gone.png'] } : {}) }) };
    }, join(root, 'receipts'), { platform: 'linux' });
    const make = async () => (await registry.providers[0]!.invoke({ requires: 'bookforge.pdf@1', graphInput: { manuscript, outDir, style: 'business' } } as never)) as { result: { missing_pictures?: string[] } };
    expect((await make()).result.missing_pictures).toEqual(['gone.png']);
    await make();
    expect(renders).toBe(1);                                   // nothing changed: the stored book
    writeFileSync(join(folder, 'one.png'), 'other bytes'); await make();
    expect(renders).toBe(2);                                   // only a picture changed
    writeFileSync(join(folder, 'gone.png'), 'now here');
    expect((await make()).result.missing_pictures).toBeUndefined();
    expect(renders).toBe(3);                                   // the missing one was added: no old «missing» sentence
    writeFileSync(join(folder, 'named.png'), 'named, changed'); await make();
    expect(renders).toBe(4);                                   // a picture given by name
    await make();
    expect(renders).toBe(4);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the key reads pictures by the rule that finds them: inside the folder by content, everything else by name only', () => {
  const root = mkdtempSync(join(tmpdir(), 'book-pictures-rule-'));
  try {
    const folder = join(root, 'ms'); mkdirSync(folder);
    writeFileSync(join(root, 'secret.png'), 'outside'); writeFileSync(join(folder, 'in.png'), 'inside'); writeFileSync(join(folder, 'note.txt'), 'text');
    try { symlinkSync(join(root, 'secret.png'), join(folder, 'link.png')); } catch { /* no links here */ }
    writeFileSync(join(folder, 'book.md'), '# T\n\n![a](in.png) ![b](../secret.png) ![c](link.png) ![d](https://example.test/x.png) ![e](note.txt) ![f](/etc/x.png)\n');
    const seen = Object.fromEntries(manuscriptPictures(join(folder, 'book.md')) as [string, string | null][]);
    expect(typeof seen['in.png']).toBe('string');
    for (const name of ['../secret.png', 'link.png', 'https://example.test/x.png', 'note.txt', '/etc/x.png']) expect(seen[name]).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
