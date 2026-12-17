import { expect, test } from 'bun:test';
import { ps51Argv } from './ps51.js';

// WIN-PS51-OVER-SSH: the body crosses as UTF-16LE base64 through cmd /c to Windows PowerShell 5.1 — never pwsh 7.
test('ps51Argv: cmd /c %SystemRoot% powershell.exe · the encoded command decodes to the body with progress off', () => {
  const body = "Write-Output '한글 ✓'; exit 3";
  const argv = ps51Argv(body);
  expect(argv.slice(0, 3)).toEqual(['cmd', '/c', '%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe']);
  expect(argv).not.toContain('pwsh');
  expect(argv.at(-2)).toBe('-EncodedCommand');
  expect(Buffer.from(argv.at(-1)!, 'base64').toString('utf16le')).toBe("$ProgressPreference='SilentlyContinue';" + body);
});
