import { describe, expect, test } from 'bun:test';
import { verifyDesktopCliVersion } from './desktop-cli-version.js';

const revision = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

describe('desktop CLI prerequisite', () => {
  test('accepts the requested version from the public installer', () => {
    const calls: string[] = [];
    const result = verifyDesktopCliVersion('0.4.25', 'fixture/release', (command, args) => {
      calls.push(command);
      if (command === 'curl') {
        expect(args).toEqual(['-fsSL', 'https://github.com/fixture/release/releases/download/v0.4.25/install.sh']);
        return { status: 0, stdout: 'installer', stderr: '' };
      }
      if (command === 'bash') return { status: 0, stdout: '', stderr: '' };
      return { status: 0, stdout: `0.4.25 ${revision}\n`, stderr: '' };
    });
    expect(result).toBe(true);
    expect(calls).toHaveLength(3);
  });

  test('rejects a mismatched version and failed install', () => {
    const wrong = (command: string) => ({ status: 0, stdout: command === 'curl' ? 'installer' : `0.4.24 ${revision}`, stderr: '' });
    expect(verifyDesktopCliVersion('0.4.25', 'fixture/release', wrong)).toBe(false);
    const failed = (command: string) => ({ status: command === 'bash' ? 1 : 0, stdout: 'installer', stderr: '' });
    expect(verifyDesktopCliVersion('0.4.25', 'fixture/release', failed)).toBe(false);
  });

  test('rejects missing, malformed, and timed-out version answers', () => {
    for (const answer of ['', 'unknown', '0.4.25 broken']) {
      const probe = (command: string) => ({ status: 0, stdout: command === 'curl' ? 'installer' : answer, stderr: '' });
      expect(verifyDesktopCliVersion('0.4.25', 'fixture/release', probe)).toBe(false);
    }
    const timeout = () => ({ status: null, stdout: '', stderr: '' });
    expect(verifyDesktopCliVersion('0.4.25', 'fixture/release', timeout)).toBe(false);
  });
});
