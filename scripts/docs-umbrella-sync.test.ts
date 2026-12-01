import { describe, expect, test } from 'bun:test';
import { checkChangedDocs, ensureSectionLinks, planUmbrellaPlacements, renderDigest } from './docs-umbrella-sync';

describe('docs umbrella change report', () => {
  const path = 'docs/conductor/Foo.md';
  test('requires a header and CONDUCTOR link for changed umbrella docs', () => {
    expect(checkChangedDocs([path], '', () => '# Foo')).toEqual([
      { path, reason: 'missing umbrella header in first six body lines' },
      { path, reason: 'no direct CONDUCTOR link; assess section placement manually' },
    ]);
    expect(checkChangedDocs([path], '[Foo](Foo.md#x)', () => '---\nx: 1\n---\n# Foo\n> 🔗 우산 — CONDUCTOR §2')).toEqual([]);
  });
  test('ignores deletions and cell fragments; does not hide docs from digest', () => {
    const paths = [path, 'docs/conductor/cells/a.md', 'docs/manual/a.md', path, 'src/x.ts'];
    expect(checkChangedDocs(paths, '', () => null)).toEqual([]);
    expect(renderDigest(paths, [], 'base..head')).toBe('Docs changes: base..head\n- docs/conductor/Foo.md\n- docs/conductor/cells/a.md\n- docs/manual/a.md\nUmbrella review:\n- no issues detected');
  });
  test('rejects late header', () => {
    const body = '# title\n1\n2\n3\n4\n5\n🔗 우산 CONDUCTOR';
    expect(checkChangedDocs([path], '[Foo](Foo.md)', () => body)).toHaveLength(1);
  });
});

describe('umbrella placement — both sides must point at the same section', () => {
  const path = 'docs/conductor/Foo.md';
  const body = (section: number | null) => `# Foo\n${section === null ? '' : `> 🔗 우산 — CONDUCTOR §${section}`}`;
  const conductorWith = (sections: string) => `# CONDUCTOR\n${sections}`;

  test('confirmed: header §2 and CONDUCTOR §2 link agree → no insert, re-run idempotent', () => {
    const conductor = conductorWith('## 1. One\n\nintro\n\n## 2. Two\n\n- [Foo](Foo.md)\n');
    const first = planUmbrellaPlacements([path], conductor, () => body(2));
    expect(first).toEqual([{ path, title: 'Foo', headerSection: 2, linkedSections: [2], status: 'confirmed', detail: 'confirmed in CONDUCTOR §2' }]);
    const ensured = ensureSectionLinks(conductor, first);
    expect(ensured.changed).toBe(false);
    expect(ensured.next).toBe(conductor);
    expect(planUmbrellaPlacements([path], ensured.next, () => body(2))).toEqual(first); // re-run idempotent
  });

  test('confirmed insert: header §2, section §2 exists, no conflicting link → link appended once, re-run no-op', () => {
    const conductor = conductorWith('## 1. One\n\nintro\n\n## 2. Two\n\nexisting prose\n\n## 3. Three\n\n- other\n');
    const first = planUmbrellaPlacements([path], conductor, () => body(2));
    expect(first[0].status).toBe('confirmed');
    expect(first[0].detail).toBe('header names CONDUCTOR §2; link missing there');
    const ensured = ensureSectionLinks(conductor, first);
    expect(ensured.changed).toBe(true);
    expect(ensured.added).toEqual([`${path} → CONDUCTOR §2`]);
    expect(ensured.next).toContain('- [Foo](Foo.md)');
    expect(ensured.next.slice(0, conductor.indexOf('## 3.'))).toBe(conductor.slice(0, conductor.indexOf('## 3.'))); // earlier sections untouched
    const again = ensureSectionLinks(ensured.next, planUmbrellaPlacements([path], ensured.next, () => body(2)));
    expect(again.changed).toBe(false);
    expect(again.next).toBe(ensured.next); // no duplicate link on re-run
  });

  test('conflict: header §2 but CONDUCTOR §3 links the doc → needs-reconfirmation, no edit', () => {
    const conductor = conductorWith('## 2. Two\n\n\n## 3. Three\n\n- [Foo](Foo.md)\n');
    const first = planUmbrellaPlacements([path], conductor, () => body(2));
    expect(first[0].status).toBe('needs-reconfirmation');
    expect(first[0].detail).toContain('conflict');
    expect(ensureSectionLinks(conductor, first)).toEqual({ next: conductor, changed: false, added: [] });
  });

  test('one side missing: header names §9 but no §9 section → needs-reconfirmation, no edit', () => {
    const conductor = conductorWith('## 2. Two\n\nno links here\n');
    const first = planUmbrellaPlacements([path], conductor, () => body(9));
    expect(first[0].status).toBe('needs-reconfirmation');
    expect(first[0].detail).toBe('header names CONDUCTOR §9 but no such section; no auto edit');
    expect(ensureSectionLinks(conductor, first).changed).toBe(false);
  });

  test('missing header: no explicit § declaration → needs-reconfirmation, no edit even when §3 links the doc', () => {
    const conductor = conductorWith('## 3. Three\n\n- [Foo](Foo.md)\n');
    const first = planUmbrellaPlacements([path], conductor, () => body(null));
    expect(first[0].status).toBe('needs-reconfirmation');
    expect(first[0].detail).toContain('missing umbrella header');
    expect(ensureSectionLinks(conductor, first).changed).toBe(false);
  });

  test('unrelated docs, cells and deletions never place and never edit', () => {
    const conductor = conductorWith('## 2. Two\n\n- [Foo](Foo.md)\n');
    const paths = ['docs/manual/x.md', 'docs/conductor/cells/a.md', 'src/x.ts', path];
    const read = (p: string) => (p === path ? body(2) : null);
    expect(planUmbrellaPlacements(paths, conductor, read)).toEqual([{ path, title: 'Foo', headerSection: 2, linkedSections: [2], status: 'confirmed', detail: 'confirmed in CONDUCTOR §2' }]);
    expect(ensureSectionLinks(conductor, planUmbrellaPlacements(paths, conductor, read)).changed).toBe(false);
  });
});
