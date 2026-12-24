import { expect, test } from 'bun:test';
import { findOnPath, installedOnPath, vendorBinary } from './subscription-sign-in.js';

const env = { Path: 'C:\\npm;C:\\Elanous\\bin;C:\\claude', PATHEXT: '.COM;.EXE;.BAT;.CMD', HOME: 'C:\\Users\\kim' } as unknown as NodeJS.ProcessEnv;
const pc = (...files: string[]) => (path: string) => files.includes(path);

test('Windows: eln.cmd and an npm codex.cmd are installed, and neither is given out as a file to start', () => {
  const exists = pc('C:\\npm\\codex', 'C:\\npm\\codex.cmd', 'C:\\Elanous\\bin\\eln.cmd');
  for (const name of ['eln', 'codex']) {
    expect(installedOnPath(name, env, 'win32', exists)).toBe(true);
    expect(findOnPath(name, env, 'win32', exists)).toBeNull();
  }
  expect(installedOnPath('grok', env, 'win32', exists)).toBe(false);
});

test('Windows: with only an npm claude.cmd the sign-in never gets the .cmd, which fails without a shell', () => {
  const own = vendorBinary('claude', env, 'win32', pc('C:\\npm\\claude', 'C:\\npm\\claude.cmd'));
  expect(own ?? '').not.toMatch(/^C:\\npm\\/); // the program that comes with elanous, or none
  expect(vendorBinary('claude', env, 'win32', pc('C:\\npm\\claude.cmd', 'C:\\claude\\claude.exe'))).toBe('C:\\claude\\claude.exe');
});
