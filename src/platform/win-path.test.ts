import { expect, test } from 'bun:test';
import { nativeFilePath, oneDriveConfigWarning } from './win-path.js';

test('MAX_PATH counts UTF-16 units including NUL and preserves drive and UNC roots', () => {
  const short = 'C:\\' + '홍길동\\'.repeat(64);
  expect(short.length).toBe(259);
  expect(nativeFilePath(short, 'win32')).toBe(short);
  const long = short + '문';
  const extended = '\\\\?\\' + long;
  expect(nativeFilePath(long, 'win32')).toBe(extended);
  expect(nativeFilePath(extended, 'win32')).toBe(extended);
  expect(nativeFilePath(long, 'linux')).toBe(long);
  const unc = '\\\\server\\share\\' + long.slice(3);
  expect(nativeFilePath(unc, 'win32')).toBe('\\\\?\\UNC\\server\\share\\' + long.slice(3));
});

test('only Windows OneDrive permission failures are recoverable', () => {
  const path = 'C:\\OneDrive - Team\\문서\\config.json';
  expect(oneDriveConfigWarning(path, 'EPERM', 'win32')).toContain('EPERM');
  expect(oneDriveConfigWarning(path, 'EIO', 'win32')).toBeUndefined();
  expect(oneDriveConfigWarning(path, 'EACCES', 'darwin')).toBeUndefined();
  expect(oneDriveConfigWarning('C:\\NotOneDrive\\config.json', 'EACCES', 'win32')).toBeUndefined();
});
