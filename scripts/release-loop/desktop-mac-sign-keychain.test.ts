import { describe, expect, test } from 'bun:test';
import { unlockMacKeychain, type InputRunner, type MacSigning } from './desktop-mac-sign.js';

const signing: MacSigning = {
  identity: 'Developer ID Application: Example', keychainPath: '/tmp/synthetic.keychain-db',
  notaryProfile: 'synthetic-profile', keychainPassword: 'synthetic-password',
};

describe('release signing keychain preparation', () => {
  test('unlocks then sets the partition list through separate stdin-only commands', () => {
    const calls: Array<{ command: string; args: string[]; input: string; timeout?: number }> = [];
    const run: InputRunner = (command, args, input, timeout) => {
      calls.push({ command, args, input, timeout });
      return { status: 0 };
    };
    const timeout = 5000; // 출처: #48236 keychain unlock per-command budget
    unlockMacKeychain(signing, run, timeout);
    expect(calls.map(({ command, args, timeout }) => ({ command, args, timeout }))).toEqual([
      { command: 'security', args: ['-i'], timeout },
      { command: 'security', args: ['-i'], timeout },
    ]);
    expect(calls[0]!.input).toBe('unlock-keychain -p "synthetic-password" "/tmp/synthetic.keychain-db"\n');
    expect(calls[1]!.input).toBe('set-key-partition-list -S apple-tool:,apple:,codesign: -k "synthetic-password" "/tmp/synthetic.keychain-db"\n');
    expect(JSON.stringify(calls.map(({ command, args }) => ({ command, args })))).not.toContain(signing.keychainPassword);
  });

  test('stops when unlock fails even if a later command would succeed', () => {
    let calls = 0;
    // Model security -i: a script returns the status of its last command.
    const run: InputRunner = (_command, _args, input) => {
      calls++;
      const commands = input.trim().split('\n');
      return { status: commands.at(-1)!.startsWith('unlock-keychain') ? 1 : 0 };
    };
    expect(() => unlockMacKeychain(signing, run, 5000)).toThrow('Mac signing keychain unlock failed');
    expect(calls).toBe(1);
  });

  test('stops on partition-list failure without leaking the password', () => {
    let calls = 0;
    const run: InputRunner = () => ({ status: ++calls === 2 ? 1 : 0 });
    expect(() => unlockMacKeychain(signing, run, 5000)).toThrow('Mac signing keychain key access setup failed');
    expect(calls).toBe(2);
  });
});
