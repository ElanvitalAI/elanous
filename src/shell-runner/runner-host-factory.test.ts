import { expect, test } from 'bun:test';
import { createRunnerHostFactory } from './runner-host-factory.js';

test('interactive host selects PowerShell and honors an explicit override', () => {
  const shells: (string | undefined)[] = [];
  for (const defaultShell of [undefined, 'custom']) {
    const hosts = createRunnerHostFactory({
      defaultShell, getSessionCwd: () => process.cwd(),
      shellDeps: { platform: 'win32', env: { PATH: 'C:\\Tools' }, existsSync: path => path === 'C:\\Tools\\pwsh.exe' },
      terminalFactory: (_, spec) => { shells.push(spec.shell); throw new Error('stop before PTY'); },
    });
    hosts.factory({ command: ['echo', 'hi'], mode: 'vw' });
  }
  expect(shells).toEqual(['C:\\Tools\\pwsh.exe', 'custom']);
});
