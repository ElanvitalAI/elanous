import { describe, expect, test } from 'bun:test';
import { credentialsFromUsageCommand } from './patrol-run.js';

const stdout = JSON.stringify({ rows: [
  { provider: 'codex', credits: { status: 'ok', usedPercent: 87 }, resetCredits: { status: 'expiring-soon', expiresAt: '2030-01-01T00:00:00Z' } },
  { provider: 'grok', credits: { status: 'ok', usedPercent: 24 } },
] });
const expected = [
  { provider: 'codex', account: 'default', usedPercent: 87, expiresAt: '2030-01-01T00:00:00Z' },
  { provider: 'grok', account: 'default', usedPercent: 24, expiresAt: null },
];

describe('usage command measurement', () => {
  test('accepts status 0 with rows', () => {
    expect(credentialsFromUsageCommand({ status: 0, signal: null, stdout })).toEqual(expected);
  });
  test('accepts status 1 with rows and preserves numbers and expiry', () => {
    expect(credentialsFromUsageCommand({ status: 1, signal: null, stdout })).toEqual(expected);
  });
  test('rejects status 1 without JSON', () => {
    expect(() => credentialsFromUsageCommand({ status: 1, signal: null, stdout: 'not JSON' })).toThrow();
  });
  test('rejects status 1 without rows', () => {
    expect(() => credentialsFromUsageCommand({ status: 1, signal: null, stdout: '{}' })).toThrow();
  });
  test('rejects status 2 even with rows', () => {
    expect(() => credentialsFromUsageCommand({ status: 2, signal: null, stdout })).toThrow();
  });
  test('rejects a signal even with rows', () => {
    expect(() => credentialsFromUsageCommand({ status: null, signal: 'SIGTERM', stdout })).toThrow();
  });
  test('rejects a timeout even with rows', () => {
    expect(() => credentialsFromUsageCommand({ status: null, signal: null, stdout })).toThrow();
  });
  test('rejects malformed successful output', () => {
    expect(() => credentialsFromUsageCommand({ status: 0, signal: null, stdout: 'not JSON' })).toThrow();
    expect(() => credentialsFromUsageCommand({ status: 0, signal: null, stdout: '{}' })).toThrow();
  });
  test('rejects a signal even if status is 1', () => {
    expect(() => credentialsFromUsageCommand({ status: 1, signal: 'SIGTERM', stdout })).toThrow();
  });
});
