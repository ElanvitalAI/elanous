import { expect, test } from 'bun:test';
import { boxCandidatesForSite, ProfileBook, parseProfilesPolicy, type BrowserProfile, type ProfileStore } from './profiles.js';

test('profile limit refusal lists the existing boxes and does not create another', () => {
  const boxes = ['work', 'personal'];
  const policy = { ...parseProfilesPolicy(), maxProfiles: boxes.length };
  let data: ReturnType<ProfileStore['read']> = null;
  const store: ProfileStore = {
    read: () => data,
    write: (next) => { data = next; },
    appendCard: () => {},
  };
  const book = new ProfileBook(policy, store);
  for (const name of boxes) expect(book.ensure({ name, owner: 'person' }).ok).toBe(true);
  const refusal = book.ensure({ name: 'other', owner: 'person' });
  expect(refusal.ok).toBe(false);
  if (!refusal.ok) {
    expect(refusal.code).toBe('limit');
    expect(refusal.detail).toContain('personal, work');
  }
  expect(book.list().map((profile) => profile.name).sort()).toEqual(['personal', 'work']);
});

test('box names must match the policy exactly, without trimming into another box', () => {
  let data: ReturnType<ProfileStore['read']> = null;
  const store: ProfileStore = { read: () => data, write: (next) => { data = next; }, appendCard: () => {} };
  const book = new ProfileBook(parseProfilesPolicy(), store);
  for (const name of [' work', 'work ', 'Work', '../work', '']) {
    const result = book.ensure({ name, owner: 'person' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('bad-name');
  }
  expect(book.list()).toEqual([]);
});

test('site box candidates require a sign-in, account name, or remembered choice', () => {
  const base = (name: string): BrowserProfile => ({ name, owner: 'member', partition: 'persist:elanous-browser-' + name, aside: { profile: 'aside-' + name, account: null }, createdAt: '', sites: {} });
  const signed = base('signed'); signed.sites.desktop = { 'site.example': 'signed-in' };
  const account = base('account'); account.accounts = { 'site.example': 'account-id' };
  const empty = base('empty');
  expect(boxCandidatesForSite([signed, account, empty], 'member', 'site.example')).toEqual(['signed', 'account']);
  expect(boxCandidatesForSite([signed, account, empty], 'member', 'other.example', { 'member\u0000other.example': 'empty' })).toEqual(['empty']);
});

test('site box choices and candidates normalize owner the same way as ensure', () => {
  let data: ReturnType<ProfileStore['read']> = null;
  const store: ProfileStore = { read: () => data, write: (next) => { data = next; }, appendCard: () => {} };
  const book = new ProfileBook(parseProfilesPolicy(), store);
  expect(book.ensure({ name: 'work', owner: '' }).ok).toBe(true);
  expect(book.ensure({ name: 'personal', owner: '  agent  ' }).ok).toBe(true);
  book.markSignedIn('work', 'desktop', 'shop.example.com');
  book.markSignedIn('personal', 'desktop', 'shop.example.com');

  expect(book.candidatesForSite('', 'shop.example.com')).toEqual(['work', 'personal']);
  expect(book.candidatesForSite('  agent  ', 'shop.example.com')).toEqual(['work', 'personal']);
  expect(book.setBoxForSite('', 'shop.example.com', 'work')).toBe(true);
  expect(book.boxForSite('agent', 'shop.example.com')).toBe('work');
  expect(book.boxForSite('  agent  ', 'shop.example.com')).toBe('work');
  expect(book.setBoxForSite('other-owner', 'shop.example.com', 'work')).toBe(false);
  expect(book.setNoBoxForSite('', 'public.example.com')).toBe(true);
  expect(book.noBoxForSite('agent', 'public.example.com')).toBe(true);
  expect(book.noBoxForSite('other-owner', 'public.example.com')).toBe(false);
});

test('site box candidates ignore empty account names and inherited property keys', () => {
  const blank: BrowserProfile = { name: 'blank', owner: 'member', partition: 'persist:elanous-browser-blank', aside: { profile: 'aside-blank', account: null }, createdAt: '', sites: {}, accounts: { 'site.example': '' } };
  expect(boxCandidatesForSite([blank], 'member', 'site.example')).toEqual([]);
  expect(boxCandidatesForSite([blank], 'member', 'toString')).toEqual([]);
  expect(boxCandidatesForSite([blank], 'member', 'constructor')).toEqual([]);
});

test('a signed-out transient box can be removed without touching another owner', () => {
  let data: ReturnType<ProfileStore['read']> = null;
  const store: ProfileStore = { read: () => data, write: (next) => { data = next; }, appendCard: () => {} };
  const book = new ProfileBook(parseProfilesPolicy(), store);
  expect(book.ensure({ name: 'browser-jobs-run', owner: 'person' }).ok).toBe(true);
  expect(book.ensure({ name: 'other', owner: 'other-person' }).ok).toBe(true);
  expect(book.signOut('browser-jobs-run', 'person')).toBe(true);
  expect(book.remove('browser-jobs-run', 'other-person')).toBe(false);
  expect(book.remove('browser-jobs-run', 'person')).toBe(true);
  expect(book.list().map((profile) => profile.name)).toEqual(['other']);
});
