import { expect, test } from 'bun:test';
import { codexBackend, resolveMissionCommand } from './backends.js';

test('Windows keeps a native PATHEXT hit, including a backend with account overrides', () => {
  expect(resolveMissionCommand({ ...codexBackend, env: { CODEX_HOME: 'C:\\test' } }, {
    platform: 'win32', which: tool => tool === 'codex' ? 'C:\\tools\\codex.EXE' : null,
  })).toBe('C:\\tools\\codex.EXE');
});

test('Windows skips an extensionless npm shim and preserves spaces in its wrapper path', () => {
  expect(resolveMissionCommand(codexBackend, {
    platform: 'win32', which: tool => 'C:\\한글 폴더\\' + tool,
  })).toBe('C:\\한글 폴더\\codex.cmd');
});

test('custom command and Darwin argv bypass lookup', () => {
  const which = () => { throw new Error('unexpected PATH lookup'); };
  expect(resolveMissionCommand({ ...codexBackend, cmd: 'D:\\bin\\custom.exe' }, { platform: 'win32', which })).toBe('D:\\bin\\custom.exe');
  expect(resolveMissionCommand(codexBackend, { platform: 'darwin', which })).toBe('codex');
});
