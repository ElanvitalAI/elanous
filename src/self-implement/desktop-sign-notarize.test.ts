import { describe, expect, test } from 'bun:test';
import { signAndNotarizeDesktopDmg, type CommandRunner, type SigningOptions } from './desktop-sign-notarize.js';

const options: SigningOptions = {
  dmgPath: '/release/app.dmg', keychainPath: '/keychains/release.keychain-db',
  keychainPassword: 'synthetic-password-secret', identity: 'Developer ID Application: Example (TEAM)',
  notaryProfile: 'synthetic-profile',
};
const expected = [
  ['security', ['-i']],
  ['security', ['-i']],
  ['codesign', ['--force', '--sign', options.identity, '--keychain', options.keychainPath, '--timestamp', options.dmgPath]],
  ['xcrun', ['notarytool', 'submit', options.dmgPath, '--keychain-profile', options.notaryProfile, '--keychain', options.keychainPath, '--wait', '--output-format', 'json']],
  ['xcrun', ['stapler', 'staple', options.dmgPath]],
  ['codesign', ['--verify', '--strict', options.dmgPath]],
  ['spctl', ['-a', '-vv', '--type', 'open', '--context', 'context:primary-signature', options.dmgPath]],
  ['xcrun', ['stapler', 'validate', options.dmgPath]],
];

function runner(failAt = -1, response?: string) {
  const calls: unknown[] = [];
  const inputs: Array<string | undefined> = [];
  const run: CommandRunner = (file, args, input) => {
    const index = calls.length;
    calls.push([file, args]);
    inputs.push(input);
    return {
      status: index === failAt ? 1 : 0,
      stdout: index === 3 ? (response ?? '{"status":"Accepted"}') : options.keychainPassword,
      stderr: index === 6 ? 'source=Notarized Developer ID\n' : options.keychainPassword,
    };
  };
  return { calls, inputs, run };
}

describe('SSH signing contract', () => {
  test('signs and notarizes without a TTY, verifies fail-closed, and never exposes credentials', () => {
    const fake = runner();
    const result = signAndNotarizeDesktopDmg(options, fake.run);
    expect(result).toEqual({ ok: true });
    expect(JSON.stringify(result)).not.toContain(options.keychainPassword);
    expect(fake.calls).toEqual(expected);
    expect(JSON.stringify(fake.calls)).not.toContain(options.keychainPassword);
    expect(fake.inputs[0]).toBe(`unlock-keychain -p "${options.keychainPassword}" "${options.keychainPath}"\n`);
    expect(fake.inputs[1]).toBe(`set-key-partition-list -S apple-tool:,apple: -k "${options.keychainPassword}" "${options.keychainPath}"\n`);
  });
  test('rejects control characters in keychain input before running commands', () => {
    for (const override of [{ keychainPassword: 'secret\nhelp' }, { keychainPath: '/tmp/a\nhelp' }]) {
      const fake = runner();
      expect(() => signAndNotarizeDesktopDmg({ ...options, ...override }, fake.run)).toThrow('Invalid keychain configuration');
      expect(fake.calls).toEqual([]);
    }
  });
  test.each(expected.map((_, index) => [index]))('aborts on command failure at step %i without leaking output', (index) => {
    const fake = runner(index);
    let message = '';
    try { signAndNotarizeDesktopDmg(options, fake.run); } catch (error) { message = String(error); }
    expect(message).toContain('failed');
    expect(message).not.toContain(options.keychainPassword);
    expect(fake.calls.length).toBe(index + 1);
  });
  test.each(['{"status":"Invalid"}', '{"status":"In Progress"}', 'invalid json'])('rejects ambiguous or rejected notarization %s', response => {
    const fake = runner(-1, response);
    expect(() => signAndNotarizeDesktopDmg(options, fake.run)).toThrow();
    expect(fake.calls.length).toBe(4);
  });
  test('rejects missing notarized Gatekeeper source before staple validation', () => {
    const fake = runner();
    const run: CommandRunner = (file, args) => {
      const result = fake.run(file, args);
      return file === 'spctl' ? { ...result, stderr: 'source=Developer ID' } : result;
    };
    expect(() => signAndNotarizeDesktopDmg(options, run)).toThrow('Gatekeeper verification not notarized');
    expect(fake.calls.length).toBe(7);
  });
  test('rejects missing configuration and non-Developer ID without running commands', () => {
    for (const override of [{ keychainPassword: '' }, { identity: '' }, { notaryProfile: '' }, { identity: 'Apple Development: example' }]) {
      const fake = runner();
      expect(() => signAndNotarizeDesktopDmg({ ...options, ...override }, fake.run)).toThrow();
      expect(fake.calls).toEqual([]);
    }
  });
  test('does not expose exceptions thrown by the process boundary', () => {
    expect(() => signAndNotarizeDesktopDmg(options, () => { throw new Error(options.keychainPassword); })).toThrow('keychain unlock failed');
  });
});
