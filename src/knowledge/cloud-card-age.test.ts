import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listCloudCardsOlderThanAgeLimit } from './cloud-card-age.js';

const now = Date.parse('2027-03-10T00:00:00Z');

function fixture() {
  const root = mkdtempSync(join(import.meta.dir, '../../.tmp-cloud-card-age-'));
  const content = join(root, 'packs/cloud-expansion/content');
  mkdirSync(content, { recursive: true });
  writeFileSync(join(root, 'packs/cloud-expansion/cloud-card-age-policy.json'), '{"maxAgeDays":30}');
  writeFileSync(join(content, 'old.json'), JSON.stringify({ id: 'old', title: 'Old service', source: 'https://vendor.test/old', sources: [{ url: 'https://vendor.test/old', read: '2026-12-01T00:00:00Z' }] }));
  writeFileSync(join(content, 'fresh.json'), JSON.stringify({ id: 'fresh', title: 'Fresh service', source: 'https://vendor.test/fresh', sources: [{ url: 'https://vendor.test/fresh', read: '2027-03-01T00:00:00Z' }] }));
  return { root, content, policyPath: join(root, 'packs/cloud-expansion/cloud-card-age-policy.json') };
}

test('lists stale cloud cards oldest first with link and display age, excluding fresh cards', () => {
  const f = fixture();
  try {
    const result = listCloudCardsOlderThanAgeLimit({ contentDir: f.content, policyPath: f.policyPath, now });
    expect(result.map(card => card.id)).toEqual(['old']);
    expect(result[0]).toMatchObject({ link: 'https://vendor.test/old', readOn: '2026-12-01' });
    expect(result[0]?.text).toContain('read on 2026-12-01\nsource age: 99 days');
    expect(result.some(card => card.id === 'fresh')).toBe(false);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('a failed policy read is explicit instead of an empty result', () => {
  const f = fixture();
  try {
    expect(() => listCloudCardsOlderThanAgeLimit({ contentDir: f.content, policyPath: join(f.root, 'missing-policy.json'), now })).toThrow(/could not read cloud card age policy/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('treats a card without a source-read time as stale', () => {
  const f = fixture();
  try {
    writeFileSync(join(f.content, 'unread.json'), JSON.stringify({ id: 'unread', source: 'https://vendor.test/unread', sources: [{ url: 'https://vendor.test/unread' }, { url: 'https://vendor.test/fresh', read: '2027-03-01T00:00:00Z' }] }));
    const result = listCloudCardsOlderThanAgeLimit({ contentDir: f.content, policyPath: f.policyPath, now });
    expect(result.map(card => card.id)).toEqual(['unread', 'old']);
    expect(result[0]?.text).toContain('read on unknown\nsource age: unknown');
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
