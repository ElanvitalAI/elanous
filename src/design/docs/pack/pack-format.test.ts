import { describe, expect, test } from 'bun:test';
import { canOpen, checkManifest, NEWER_VERSION_MESSAGE, readManifest, writeManifest, type PackManifest } from './pack-format.js';

const example = (): PackManifest => ({
  format: 'elanous-project', formatVersion: '1.0', needs: ['markdown', 'future'],
  project: { id: 'p', name: 'Project', madeAt: '2026-01-01T00:00:00Z' },
  files: [{ path: 'docs/a.md', kind: 'markdown', bytes: 0, sha256: '0'.repeat(64) }, { path: 'docs/b.future', kind: 'future', bytes: 0, sha256: '0'.repeat(64) }],
  map: null, boards: [], structure: null, collaboration: [], state: {}, 'left out': [], thumbnail: null,
});

describe('project manifest', () => {
  test('written manifests check and future fields survive', () => {
    const manifest = { ...example(), formatVersion: '1.9', futureField: { hello: 'world' } };
    const read = readManifest(writeManifest(manifest));
    expect(read.ok).toBe(true);
    if (!read.ok) throw new Error(read.errors.join(', '));
    expect(read.manifest.futureField).toEqual({ hello: 'world' });
    expect(canOpen(read.manifest, '1.0')).toEqual({ ok: true, unknownNeeds: ['future'], canShow: ['docs/a.md'], cannotShow: ['docs/b.future'] });
  });
  test('new major refuses with needed version', () => {
    expect(canOpen({ ...example(), formatVersion: '2.0' }, '1.0')).toEqual({ ok: false, message: NEWER_VERSION_MESSAGE, neededVersion: '2.0' });
  });
  test('other formats and unsafe paths fail', () => {
    expect(checkManifest({})).toEqual({ ok: false, errors: ['Not an Elanous project manifest'] });
    expect(checkManifest({ ...example(), format: 'other' }).ok).toBe(false);
    for (const path of ['../a', 'docs/../a', '/a', 'C:/a', 'C:a', 'docs\\a']) {
      const m = example(); m.files[0]!.path = path;
      expect(checkManifest(m).ok).toBe(false);
    }
    expect(readManifest('{').ok).toBe(false);
  });
});
