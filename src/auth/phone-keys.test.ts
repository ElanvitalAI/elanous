import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimPhoneInvite, endPhone, listPhones, makePhoneInvite, matchPhoneKey, phoneInviteState } from './phone-keys.js';

const DAY = 86_400_000;
function folder(run: (dir: string) => void): void { const dir = mkdtempSync(join(tmpdir(), 'phone-keys-')); try { run(dir); } finally { rmSync(dir, { recursive: true, force: true }); } }

test('thirty days without use end a phone; a day of use starts them again', () => folder((dir) => {
  const now = Date.parse('2027-01-01T00:00:00Z');
  const { key } = claimPhoneInvite(makePhoneInvite({ dir, now }).code, 'Duo', { dir, now })!;
  expect(matchPhoneKey(key, { dir, now: now + 29 * DAY })?.name).toBe('Duo');
  expect(matchPhoneKey(key, { dir, now: now + 58 * DAY })?.name).toBe('Duo');
  expect(matchPhoneKey(key, { dir, now: now + 89 * DAY })).toBeNull();
  expect(listPhones({ dir, now: now + 89 * DAY })).toEqual([]);
}));

test('a bound key needs its device; an ordinary one does not care', () => folder((dir) => {
  const bound = claimPhoneInvite(makePhoneInvite({ dir, headquarters: true }).code, 'Duo', { dir, device: 'nPhone' })!;
  expect(matchPhoneKey(bound.key, { dir })).toBeNull();
  expect(matchPhoneKey(bound.key, { dir, device: 'nOther' })).toBeNull();
  expect(matchPhoneKey(bound.key, { dir, device: 'nPhone' })?.id).toBe(bound.phone.id);
  expect(claimPhoneInvite(makePhoneInvite({ dir, headquarters: true }).code, 'x', { dir })).toBeNull();
  const plain = makePhoneInvite({ dir });
  expect(claimPhoneInvite(plain.code, 'x', { dir, device: 'nPhone' })).toBeNull();
  expect(phoneInviteState(plain.id, { dir }).state).toBe('waiting');
}));

test('a file that others can read, or a broken one, lets nobody in', () => folder((dir) => {
  const { key, phone } = claimPhoneInvite(makePhoneInvite({ dir }).code, 'Duo', { dir })!;
  if (process.platform !== 'win32') { chmodSync(join(dir, 'phone-keys.json'), 0o644); expect(matchPhoneKey(key, { dir })).toBeNull(); chmodSync(join(dir, 'phone-keys.json'), 0o600); }
  expect(matchPhoneKey(key, { dir })?.id).toBe(phone.id);
  expect(endPhone('00000000', { dir })).toBe(false);
  writeFileSync(join(dir, 'phone-keys.json'), '{');
  expect(matchPhoneKey(key, { dir })).toBeNull();
}));
