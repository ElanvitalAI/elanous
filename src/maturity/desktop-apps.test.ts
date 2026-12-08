import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { catalogRows, consentLine, entryAllowed, parseAppManifest, parseDesktopAppsPolicy, pushRecent, readRecent, type CatalogEntry } from './desktop-apps.js';

const POLICY = parseDesktopAppsPolicy(parse(readFileSync(join(import.meta.dir, '../../graphs/policies/desktop-apps.yaml'), 'utf8')));
const base = { id: 'photo-booth', name: 'Photo Booth', icon: '📸', publisher: 'Instructor', description: 'Take a photo.', permissions: ['camera'], entry: 'https://photo-booth--kd.elanous.app/' };
const entry = (over: Record<string, unknown>, extra: Partial<CatalogEntry> = {}): CatalogEntry => {
  const r = parseAppManifest({ ...base, ...over }, POLICY);
  if (!r.ok) throw new Error(r.error);
  return { manifest: r.manifest, verified: true, ...extra };
};

describe('desktop-apps policy', () => {
  test('the shipped pack reads: three rows in order, 3 pins', () => {
    expect(POLICY.rows.map((r) => r.id)).toEqual(['mine', 'shared', 'market']);
    expect(POLICY.recentMax).toBe(3);
  });
  test('a pack missing a row names its field', () => {
    const raw = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/desktop-apps.yaml'), 'utf8'));
    raw.rows = raw.rows.slice(0, 2);
    expect(() => parseDesktopAppsPolicy(raw)).toThrow('rows must name «market» once');
  });
});

describe('manifest', () => {
  test('the Booth Studio contract reads (version defaults to 1.0.0)', () => {
    const r = parseAppManifest(base, POLICY);
    expect(r.ok && r.manifest.version).toBe('1.0.0');
  });
  test('refuses unknown permissions, non-https entries, long icons', () => {
    expect(parseAppManifest({ ...base, permissions: ['root'] }, POLICY)).toEqual({ ok: false, error: expect.stringContaining('Unknown permission: root') });
    expect(parseAppManifest({ ...base, entry: 'http://example.com/' }, POLICY).ok).toBe(false);
    expect(parseAppManifest({ ...base, icon: 'a long word' }, POLICY).ok).toBe(false);
    expect(parseAppManifest({ ...base, id: 'Bad Id' }, POLICY).ok).toBe(false);
    // Only the pack's own words: inherited object properties are not permissions.
    for (const word of ['constructor', 'toString', '__proto__']) expect(parseAppManifest({ ...base, permissions: [word] }, POLICY).ok).toBe(false);
  });
  test('entry host: loopback, private, link-local/metadata, unspecified, CGNAT, mapped forms and machine/LAN names are refused', () => {
    const refused = [
      'https://127.0.0.1/', 'https://127.8.9.10/', 'https://localhost/', 'https://app.localhost/', 'https://[::1]/',
      'https://10.1.2.3/', 'https://172.16.0.1/', 'https://172.31.255.255/', 'https://192.168.1.10/', 'https://[fc00::1]/', 'https://[fd12:3456::1]/',
      'https://169.254.169.254/', 'https://[fe80::1]/', 'https://metadata.google.internal/', 'https://db.internal/',
      'https://0.0.0.0/', 'https://[::]/', 'https://100.64.0.1/', 'https://[::ffff:127.0.0.1]/', 'https://[::ffff:10.0.0.1]/',
      'https://2130706433/', 'https://printer.local/', 'https://router.home.arpa/', 'https://224.0.0.1/',
    ];
    for (const url of refused) expect([url, entryAllowed(url)]).toEqual([url, false]);
    for (const url of ['https://photo-booth--kd.elanous.app/', 'https://8.8.8.8/', 'https://172.32.0.1/', 'https://[2606:4700::1111]/']) expect([url, entryAllowed(url)]).toEqual([url, true]);
    expect(parseAppManifest({ ...base, entry: 'https://169.254.169.254/latest/meta-data/' }, POLICY)).toEqual({ ok: false, error: expect.stringContaining('public https address') });
  });
  test('entry: https only, no credentials', () => {
    expect([entryAllowed('https://a.elanous.app/'), entryAllowed('http://127.0.0.1:5173/'), entryAllowed('http://10.0.0.1/'), entryAllowed('https://u:p@a.app/'), entryAllowed('javascript:alert(1)')])
      .toEqual([true, false, false, false, false]);
  });
  test('consent line: each phrase once', () => {
    expect(consentLine(POLICY, ['camera', 'project.files:read', 'project.files:write'])).toBe('Uses: camera, files in this project');
    expect(consentLine(POLICY, [])).toBe(POLICY.consentNone);
  });
});

describe('catalogRows', () => {
  const via = { code: 'ELN-KDCL-ASS2', name: 'KD class' };
  test('installed only in My apps · shared hides the market copy · one query over all three', () => {
    const rows = catalogRows(POLICY, {
      installed: [{ id: 'timer', from: 'market', manifest: entry({ id: 'timer', name: 'Timer', permissions: [] }).manifest, verified: true, lastRunAt: '2026-12-06T09:00:00Z' }],
      shared: [entry({}, { via })],
      market: [entry({ publisher: 'Other' }), entry({ id: 'timer', name: 'Timer' }), entry({ id: 'notes', name: 'Notes', description: 'Write notes.' })],
      query: '',
    });
    expect(rows.map((r) => [r.id, r.apps.map((a) => a.id)])).toEqual([['mine', ['timer']], ['shared', ['photo-booth']], ['market', ['notes']]]);
    expect(rows[1]!.apps[0]!.publisher).toBe('Instructor · KD class');
    expect(rows[0]!.apps[0]!.needsConsent).toBe(false);
    const q = catalogRows(POLICY, { installed: [], shared: [entry({}, { via })], market: [entry({ id: 'notes', name: 'Notes', description: 'Write notes.' })], query: 'PHOTO' });
    expect(q.map((r) => r.apps.length)).toEqual([0, 1, 0]);
  });
});

describe('recent', () => {
  test('newest first, each once, kept to max; bad stored rows dropped', () => {
    const a = (id: string) => ({ id, name: id, icon: '•', entry: `https://${id}.elanous.app/` });
    let list = pushRecent([], a('one'), 3);
    for (const id of ['two', 'three', 'one', 'four']) list = pushRecent(list, a(id), 3);
    expect(list.map((x) => x.id)).toEqual(['four', 'one', 'three']);
    expect(readRecent(JSON.stringify([...list, { id: 'x', name: 'x', icon: '•', entry: 'javascript:1' }]), 3).map((x) => x.id)).toEqual(['four', 'one', 'three']);
    expect(readRecent('not json', 3)).toEqual([]);
    expect(readRecent(JSON.stringify(list), 0)).toEqual([]);
  });
});
