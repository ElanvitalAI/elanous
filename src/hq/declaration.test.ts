// CLOUD-HQ-FORMAL ① — the HQ and its standby come from one declaration (lease holder ⊕ federation.yaml hq:), never a literal.
// Expected values are independent literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { declaredHqHost, declaredStandby, hqHostOf, parseHqDeclaration, readHqDeclaration, standbyOf } from './declaration.js';
import { loadHqStandbyPolicy, parseHqStandbyPolicy } from './standby-policy.js';
import { resolveFacts } from '../kit/resource-facts/facts.js';
import { hostsFor, hqHosts } from '../kit/resource-facts/route.js';
import { readFileSync } from 'node:fs';

const FED = `version: 1
hosts:
  cloud-hq: { ssh: cloud-hq }
  cloud-sb: { ssh: cloud-sb }
  office-a: { ssh: office-a }
hq:
  authorityLocation: cloud-hq
  standby:
    warm: office-a
    cloud: cloud-sb
`;

describe('HQ declaration', () => {
  test('lease holder (fact) before hq.authorityLocation (intent) · nothing → null', () => {
    expect(hqHostOf(parseHqDeclaration(FED, null))).toBe('cloud-hq');
    expect(hqHostOf(parseHqDeclaration(FED, '{"holder":"cloud-sb","generation":6}'))).toBe('cloud-sb');
    expect(hqHostOf(parseHqDeclaration(null, null))).toBeNull();
    expect(hqHostOf(parseHqDeclaration('hq: [', 'not json'))).toBeNull();
  });
  test('standby = the first declared slot in the policy order that is not the HQ — cloud before the office warm host', () => {
    const d = parseHqDeclaration(FED, null);
    expect(standbyOf(d, ['cloud', 'warm'])).toBe('cloud-sb');
    expect(standbyOf(d, ['warm', 'cloud'])).toBe('office-a');
    // the cloud standby took the lease → the next declared slot is the standby
    expect(standbyOf(parseHqDeclaration(FED, '{"holder":"cloud-sb"}'), ['cloud', 'warm'])).toBe('office-a');
    expect(standbyOf(parseHqDeclaration('hq: { authorityLocation: cloud-hq }', null), ['cloud', 'warm'])).toBeNull();
    expect(standbyOf(d, [])).toBeNull();
  });
  test('live readers read the config dir (federation.yaml ⊕ hq/local.json)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-decl-'));
    writeFileSync(join(dir, 'federation.yaml'), FED);
    expect(readHqDeclaration(dir).standby).toEqual({ warm: 'office-a', cloud: 'cloud-sb' });
    expect(declaredHqHost(dir)).toBe('cloud-hq');
    expect(declaredStandby(dir)).toBe('cloud-sb');
    mkdirSync(join(dir, 'hq'));
    writeFileSync(join(dir, 'hq', 'local.json'), '{"holder":"office-a","generation":9}');
    expect(declaredHqHost(dir)).toBe('office-a');
    const empty = mkdtempSync(join(tmpdir(), 'hq-decl-empty-'));
    expect(declaredHqHost(empty)).toBeNull();
    expect(declaredStandby(empty)).toBeNull();
  });
  test('hq-standby.yaml standby_order: cloud first · unknown slot refused · absent = none', () => {
    expect(loadHqStandbyPolicy().standbyOrder).toEqual(['cloud', 'warm']);
    const text = readFileSync(join(import.meta.dir, '..', '..', 'graphs', 'policies', 'hq-standby.yaml'), 'utf8');
    expect(() => parseHqStandbyPolicy(text.replace('  - warm\n', '  - office\n'))).toThrow(/standby_order/u);
    expect(parseHqStandbyPolicy(text.replace(/standby_order:\n {2}- cloud\n {2}- warm\n/u, '')).standbyOrder).toEqual([]);
  });
});

describe('resource facts: the declared HQ is the HQ — no office host is the HQ by default', () => {
  const policy = { hosts: { 'cloud-hq': { registryHealth: 'ready', roles: ['gate', 'test', 'hand'], paid: true, paidApproved: true } } } as const;
  test('declared HQ excludes gates and hands; the old office HQ is a plain capacity host', () => {
    const f = resolveFacts({ actors: [], policy, hqHost: 'cloud-hq' });
    expect(hqHosts(f)).toEqual(['cloud-hq']);
    expect(hostsFor('pregate', { facts: f, probe: host => ({ host, reachable: true, load1: 1, ncpu: 4, diskFreeMb: 30_000 }) })).not.toContain('cloud-hq');
    expect(hostsFor('hand-placement', { facts: f })).not.toContain('cloud-hq');
    expect(f.hosts.find(h => h.host === 'mshq')?.hq).toBe(false);
  });
  test('no HQ known → nobody is marked HQ by default; with the HQ undeclared the same VM is a gate host', () => {
    const f = resolveFacts({ actors: [], policy, hqHost: null });
    expect(hqHosts(f)).toEqual([]);
    expect(hostsFor('pregate', { facts: f, probe: host => ({ host, reachable: true, load1: 1, ncpu: 4, diskFreeMb: 30_000 }) })).toContain('cloud-hq');
  });
});
