import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePs1File } from '../src/platform/win-ps1-write.js';

test('PowerShell writer preserves exclusive creation, permissions, and a single BOM', () => {
  const dir = mkdtempSync(join(tmpdir(), '홍길동-ps1-'));
  const path = join(dir, 'task.ps1');
  try {
    writePs1File(path, '\uFEFFWrite-Output "홍길동"\r\n', 'wx', 0o600);
    const bytes = readFileSync(path);
    expect(bytes.toString('hex')).toBe('efbbbf57726974652d4f75747075742022ed998deab8b8eb8f99220d0a');
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(() => writePs1File(path, 'different', 'wx', 0o600)).toThrow();
    expect(readFileSync(path)).toEqual(bytes);
    writePs1File(path, 'Write-Output "다음"\n', 'w', 0o600);
    expect(readFileSync(path).toString('hex')).toBe('efbbbf57726974652d4f75747075742022eb8ba4ec9d8c220a');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
