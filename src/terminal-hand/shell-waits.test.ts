import { expect, test } from 'bun:test';
import { shellWaitsFor, windowsShellWaitsFor } from './front.js';

test('a shell at its prompt takes letters one by one; whole lines are a question of its own', () => {
  const prompt = 'lflags: -icanon isig -echo echoe', hidden = 'lflags: icanon isig -echo echoe', open = 'lflags: icanon isig echo echoe';
  expect([prompt, hidden, open].map((modes) => shellWaitsFor('-zsh', modes))).toEqual(['line', 'question', 'not-known']);
  expect(shellWaitsFor('/usr/bin/fish', 'isig; icanon; iexten; echo')).toBe('not-known');
  // `sh` of Linux has no line editor: its prompt has whole lines on.
  expect([open, hidden].map((modes) => shellWaitsFor('/bin/sh', modes))).toEqual(['line', 'question']);
  expect(shellWaitsFor('-zsh', '')).toBe('not-known');
});

// Modes as read on a Windows 11 PC (1 January 2027).
test('on Windows a hidden question of PowerShell is told from its prompt', () => {
  for (const shell of ['powershell.exe', 'pwsh.exe']) {
    expect([0x1e4, 0x1e0, 0x1e7].map((mode) => windowsShellWaitsFor(`${mode} ${shell}`))).toEqual(['line', 'question', 'not-known']);
  }
  expect([0x1e7, 0x1e3].map((mode) => windowsShellWaitsFor(`${mode} cmd.exe`))).toEqual(['line', 'question']);
  expect(windowsShellWaitsFor(`${0x208} wsl.exe`)).toBe('line');
  expect(['', 'x', '484'].map(windowsShellWaitsFor)).toEqual(['not-known', 'not-known', 'not-known']);
});
