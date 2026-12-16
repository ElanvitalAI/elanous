// WIN-NATIVE-FALLBACK: a private file or folder is judged by POSIX bits only where they exist (Windows reports 0o666/0o777).
import { expect, test } from 'bun:test';
import { inWindowsCredentialRoot } from './windows-credential-root.js';
import { openToOthers } from './private-mode.js';

test('group/other bits refuse on macOS and Linux; Windows has no such bits (its ACL keeps ~/.elanous private)', () => {
  expect(openToOthers(0o40700, 'darwin')).toBe(false);
  expect(openToOthers(0o100600, 'linux')).toBe(false);
  expect(openToOthers(0o40755, 'linux')).toBe(true);
  expect(openToOthers(0o100640, 'darwin')).toBe(true);
  // what fs.stat answered for a fresh folder and file on the 12-14 test PC (Windows 11)
  expect(openToOthers(0o40777, 'win32')).toBe(false);
  expect(openToOthers(0o100666, 'win32')).toBe(false);
});

test('r4 Windows canonical credential boundaries ignore case and reject traversal', () => {
  const options = { profile: 'C:/Users/Owner', configDir: 'D:/Private', realpath: (path: string) => path };
  for (const path of ['C:/Users/Owner/x', 'c:\\USERS\\owner\\x', 'D:/PRIVATE/x']) {
    expect(inWindowsCredentialRoot(path, options)).toBe(true);
  }
  for (const path of ['C:/Users/Public/x', 'C:/ProgramData/x', 'C:/Users/Owner/../Public/x', 'C:/Users/Owner2/x']) {
    expect(inWindowsCredentialRoot(path, options)).toBe(false);
  }
});
