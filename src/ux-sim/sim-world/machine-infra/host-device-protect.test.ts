import { expect, test } from 'bun:test';
import { activeHostProtection, activeHostProtectionFromPolicy } from './host-device-protect.js';

test('protection policy parses rows and enforces inclusive start and exclusive end', () => {
  const policy = `protections:\n  - host: Example\n    reason: maintenance\n    starts_at: '2026-01-01T00:00:00Z'\n    until: '2026-01-02T00:00:00Z'\n`;
  expect(activeHostProtection('example', new Date('2025-12-31T23:59:59Z'), policy)).toBeNull();
  expect(activeHostProtection('example', new Date('2026-01-01T00:00:00Z'), policy)?.host).toBe('example');
  expect(activeHostProtection('example', new Date('2026-01-02T00:00:00Z'), policy)).toBeNull();
});

test('HOST-DEVICE-PROTECT-1: minih is protected during the interval and not after until', () => {
  const during = activeHostProtectionFromPolicy('minih', new Date('2026-12-08T12:00:00Z'));
  const after = activeHostProtectionFromPolicy('minih', new Date('2026-12-09T00:00:00Z'));
  expect(during?.host).toBe('minih');
  expect(after).toBeNull();
});
