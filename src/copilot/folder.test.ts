// DESKTOP-COPILOT-FOLDER-PICK — a Windows path typed into the goal box is the same folder for a WSL daemon.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMadePage } from '../kit/made-check/index.js';
import { daemonFolderFromInput, folderFinishPages, folderReadText, folderSnapshot } from './folder.js';
import { loadCopilotPolicy } from './goal.js';
import { writeBrandKit } from '../../apps/desktop/src/booth-studio/brand-kit.js';

test('Windows paths map to the WSL view; Linux and macOS paths and a Windows daemon keep the text', () => {
  expect(daemonFolderFromInput('C:\\Users\\you\\practice', 'linux')).toBe('/mnt/c/Users/you/practice');
  expect(daemonFolderFromInput('"D:\\Work\\Fair 2027\\"', 'linux')).toBe('/mnt/d/Work/Fair 2027');
  expect(daemonFolderFromInput('c:/Users/you', 'linux')).toBe('/mnt/c/Users/you');
  expect(daemonFolderFromInput('\\\\wsl.localhost\\Ubuntu\\home\\you\\notes', 'linux')).toBe('/home/you/notes');
  expect(daemonFolderFromInput('  /Users/you/site  ', 'darwin')).toBe('/Users/you/site');
  expect(daemonFolderFromInput('C:\\Users\\you', 'win32')).toBe('C:\\Users\\you');
  expect(daemonFolderFromInput('relative/dir', 'linux')).toBe('relative/dir');
});

test('a file called NUL (left by `> NUL` in a Unix-like shell on Windows) is not listed, and stays in the folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'copilot-nul-'));
  try {
    writeFileSync(join(dir, 'index.html'), '<p>bakery</p>');
    if (process.platform !== 'win32') { writeFileSync(join(dir, 'NUL'), 'x'); writeFileSync(join(dir, 'null.txt'), 'x'); }
    const seen = Object.keys(folderSnapshot(dir, loadCopilotPolicy()));
    expect(seen).toContain('index.html');
    expect(seen).not.toContain('NUL');
    if (process.platform !== 'win32') {
      expect(seen).toContain('null.txt');
      expect(readdirSync(dir)).toContain('NUL');
      expect(readFileSync(join(dir, 'NUL'), 'utf8')).toBe('x');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a page a part wrote with the page kit becomes whole on the disk, once; its words are what a check reads; another page stays', () => {
  const dir = mkdtempSync(join(tmpdir(), 'copilot-kit-'));
  try {
    const words = '<section class="sec say"><h2>아침 일곱 시에 문을 엽니다</h2><p>골목 끝 작은 빵집입니다. 매일 아침 직접 반죽한 빵을 굽고, 오후 세 시에 한 번 더 굽습니다.</p><ul><li>식빵은 아침에만 나옵니다</li><li>소금빵은 하루 두 번 굽습니다</li><li>월요일은 쉽니다</li></ul><p>미리 전화하시면 따로 챙겨 둡니다. 케이크는 이틀 전에 말씀해 주세요.</p></section>';
    const kit = `<!doctype html><html lang="ko" data-kit="sage"><head><title>빵집</title></head><body><section class="hero"><h1>갓 구운 아침</h1><figure class="art" data-art="tiles"></figure></section>${words}</body></html>`;
    writeFileSync(join(dir, 'index.html'), kit); writeFileSync(join(dir, 'own.html'), '<p>mine</p>'); writeFileSync(join(dir, 'a.txt'), kit);
    const paths = ['index.html', 'own.html', 'a.txt', '../out.html'];
    expect(folderFinishPages(dir, paths)).toBe(true);
    expect(readFileSync(join(dir, 'index.html'), 'utf8')).toContain('<svg');
    expect(readFileSync(join(dir, 'index.html'), 'utf8')).toContain('--accent:#1f6b4a');
    expect(folderFinishPages(dir, paths)).toBe(false);
    expect(readFileSync(join(dir, 'own.html'), 'utf8')).toBe('<p>mine</p>');
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe(kit);
    expect(folderReadText(dir, 'index.html', 4000)).toBe(kit);
    expect(readMadePage(folderReadText(dir, 'index.html', 4000)!).state).toBe('filled');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('chat page finishing reads only its own folder booth brand and refuses a broken kit', () => {
  const a = mkdtempSync(join(tmpdir(), 'page-brand-a-'));
  const b = mkdtempSync(join(tmpdir(), 'page-brand-b-'));
  try {
    const page = '<html data-kit="sage"><head></head><body>hello</body></html>';
    const kit = writeBrandKit({ logoPath: null, primary: '#123456', secondary: '#abcdef', highlight: '#ffffff', titleFont: '', bodyFont: '' });
    writeFileSync(join(a, 'brand-kit.json'), kit);
    writeFileSync(join(a, 'index.html'), page);
    writeFileSync(join(b, 'index.html'), page);
    expect(folderFinishPages(a, ['index.html'])).toBe(true);
    expect(readFileSync(join(a, 'index.html'), 'utf8')).toContain('--accent:#123456');
    expect(readFileSync(join(a, 'index.html'), 'utf8')).toContain('--accent-2:#abcdef');
    expect(folderFinishPages(a, ['index.html'])).toBe(false);
    expect(folderFinishPages(b, ['index.html'])).toBe(true);
    expect(readFileSync(join(b, 'index.html'), 'utf8')).toContain('--accent:#1f6b4a');
    writeFileSync(join(a, 'brand-kit.json'), '{broken');
    writeFileSync(join(a, 'index.html'), page);
    expect(() => folderFinishPages(a, ['index.html'])).toThrow();
    expect(readFileSync(join(a, 'index.html'), 'utf8')).toBe(page);
    expect(readFileSync(join(a, 'brand-kit.json'), 'utf8')).toBe('{broken');
  } finally { rmSync(a, { recursive: true, force: true }); rmSync(b, { recursive: true, force: true }); }
});
