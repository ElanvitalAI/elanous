// DESKTOP-COPILOT-FOLDER-PICK — a Windows path typed into the goal box is the same folder for a WSL daemon.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { daemonFolderFromInput, folderSnapshot } from './folder.js';
import { loadCopilotPolicy } from './goal.js';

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
