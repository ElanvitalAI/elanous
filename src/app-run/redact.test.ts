import { describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { containsSecret, refuseIfSecret, safeText } from './redact.js';

describe('app text protection', () => {
  test('masks generated known values and preserves surrounding text', () => {
    const value = randomBytes(24).toString('hex');
    expect(safeText(`before ${value} after`, [value])).toBe('before [redacted · 48 characters] after');
    expect(safeText('ordinary text', [''])).toBe('ordinary text');
  });
  test('masks a generated value containing regular expression metacharacters', () => {
    const value = randomBytes(12).toString('hex') + '.[+]\\';
    expect(safeText(`before ${value} after`, [value])).toBe(`before [redacted · ${value.length} characters] after`);
  });
  test('preserves the source detector and rejects the named file', () => {
    const value = 'sk-' + randomBytes(24).toString('hex');
    expect(containsSecret(value)).toBe(true);
    expect(safeText(`output ${value}`)).toBe('output [redacted · 51 characters]');
    expect(() => refuseIfSecret('src/example.ts', value)).toThrow('source contains a secret-shaped value: src/example.ts');
    expect(() => refuseIfSecret('src/example.ts', 'ordinary text')).not.toThrow();
  });
});
