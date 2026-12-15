import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePublicAppHost } from '../relay/relay-server.js';
import {
  loadPersonalSpacePolicy, personalSpaceAppOrigin, personalSpaceFor, personalSpaceHost,
} from '../members/personal-space.js';

const policy = loadPersonalSpacePolicy();

test('handle joosung owns joosung.<policy domain> for webchat and <app>--joosung.<policy domain> for apps', () => {
  const space = personalSpaceFor('joosung', policy);
  expect(space.host).toBe('joosung.elanous.app');
  expect(space.webChatOrigin).toBe('https://joosung.elanous.app');
  expect(space.appHost('notes')).toBe('notes--joosung.elanous.app');
  expect(space.appOrigin('notes')).toBe('https://notes--joosung.elanous.app/');
  expect(parsePublicAppHost(space.appHost('notes'), policy.publicDomain)).toEqual({ app: 'notes', user: 'joosung' });
});

test('edge: malformed handles and app names get no address', () => {
  for (const bad of ['jo', 'Joo Sung', 'joo--sung', '-joosung', 'a'.repeat(21), '', 42]) expect(() => personalSpaceFor(bad, policy)).toThrow();
  const space = personalSpaceFor('joosung', policy);
  for (const bad of ['admin', 'a--b', '', 'notes-pr12', 'Notes']) expect(() => space.appHost(bad)).toThrow();
});

test('edge: live member pages keep main\'s exact strings, legacy slugs included', () => {
  expect(personalSpaceHost('joosung', policy)).toBe('joosung.elanous.app');
  expect(personalSpaceAppOrigin('joosung', 'a1b2c3d4e5f6a1b2c3d4e5f6', policy)).toBe('https://a1b2c3d4e5f6a1b2c3d4e5f6--joosung.elanous.app/');
});

test('policy file is the only source of domain and separator and fails closed when malformed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'personal-space-policy-'));
  try {
    const file = join(dir, 'p.yaml');
    const valid = 'version: 1\nspace:\n  public_domain: example.test\n  app_separator: "--"\n  handle_min: 3\n  handle_max: 20\n';
    writeFileSync(file, valid);
    const custom = loadPersonalSpacePolicy(file);
    expect(personalSpaceFor('joosung', custom).appOrigin('todo')).toBe('https://todo--joosung.example.test/');
    writeFileSync(file, 'version: 1\nspace:\n  public_domain: example.test\n');
    expect(() => loadPersonalSpacePolicy(file)).toThrow();
    writeFileSync(file, valid.replace('"--"', '"---"'));
    expect(() => loadPersonalSpacePolicy(file)).toThrow(/app_separator/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
