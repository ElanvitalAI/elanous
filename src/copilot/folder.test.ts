// DESKTOP-COPILOT-FOLDER-PICK — a Windows path typed into the goal box is the same folder for a WSL daemon.
import { expect, test } from 'bun:test';
import { daemonFolderFromInput } from './folder.js';

test('Windows paths map to the WSL view; Linux and macOS paths and a Windows daemon keep the text', () => {
  expect(daemonFolderFromInput('C:\\Users\\you\\practice', 'linux')).toBe('/mnt/c/Users/you/practice');
  expect(daemonFolderFromInput('"D:\\Work\\Fair 2027\\"', 'linux')).toBe('/mnt/d/Work/Fair 2027');
  expect(daemonFolderFromInput('c:/Users/you', 'linux')).toBe('/mnt/c/Users/you');
  expect(daemonFolderFromInput('\\\\wsl.localhost\\Ubuntu\\home\\you\\notes', 'linux')).toBe('/home/you/notes');
  expect(daemonFolderFromInput('  /Users/you/site  ', 'darwin')).toBe('/Users/you/site');
  expect(daemonFolderFromInput('C:\\Users\\you', 'win32')).toBe('C:\\Users\\you');
  expect(daemonFolderFromInput('relative/dir', 'linux')).toBe('relative/dir');
});
