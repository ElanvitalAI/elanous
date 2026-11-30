import { expect, test } from 'bun:test';
import { maskSecretPreview, savedSecretConfirmation, secretSetInputGuide } from './secret-preview.js';

test('8+ character values show the first 3 and last 2 characters', () => {
  expect(maskSecretPreview('lin_api_0123456789abcdefx9')).toBe('lin…x9');
  expect(maskSecretPreview('abcdefgh')).toBe('abc…gh');
});

test('values of 5 to 7 characters show only the first and last character', () => {
  expect(maskSecretPreview('abcdefg')).toBe('a…g');
  expect(maskSecretPreview('abcde')).toBe('a…e');
});

test('values of 4 or fewer characters show no character at all (1 and 2 would be the whole value)', () => {
  expect(maskSecretPreview('x')).toBe('…');
  expect(maskSecretPreview('xy')).toBe('…');
  expect(maskSecretPreview('abcd')).toBe('…');
  expect(maskSecretPreview('🔑')).toBe('…');
  expect(savedSecretConfirmation('k', 'z')).toBe('Saved k: … (1 chars)');
});

test('non-ASCII values are counted and cut by code point', () => {
  expect(maskSecretPreview('🔑abcdefg🔒')).toBe('🔑ab…g🔒');
  expect(savedSecretConfirmation('k', '🔑abcdefg🔒')).toBe('Saved k: 🔑ab…g🔒 (9 chars)');
});

test('confirmation line carries the id, masked preview and length — never the whole value', () => {
  const line = savedSecretConfirmation('connector.linear.apiKey', 'lin_api_0123456789abcdefx9');
  expect(line).toBe('Saved connector.linear.apiKey: lin…x9 (26 chars)');
  expect(line).not.toContain('lin_api_0123456789abcdefx9');
});

test('input guide names the secret id', () => {
  expect(secretSetInputGuide('connector.linear.apiKey')).toBe('Paste the value for connector.linear.apiKey and press Enter (input is hidden)');
});
