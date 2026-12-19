import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyBundle } from '../ux-sim/sim-world/ops/knowledge-bundle.js';
import { refreshKnowledgeBundle } from './knowledge-bundle.js';

test('one graph indexes all sources, then replaces stale documents and relationships', async () => {
  const userRoot = mkdtempSync(join(tmpdir(), 'bundle-'));
  try {
    await verifyBundle(userRoot);
    const root = join(userRoot, 'knowledge-bundles/research');
    writeFileSync(join(root, 'bundle.yaml'), 'sources: [{kind: document, path: brief.txt}]');
    writeFileSync(join(root, 'brief.txt'), 'revised');
    await refreshKnowledgeBundle('research', { userRoot });
    writeFileSync(join(root, 'bundle.yaml'), 'sources: [{kind: url, url: https://example.invalid/unavailable}]');
    await expect(refreshKnowledgeBundle('research', { userRoot, fetchUrl: async () => Response.error() }))
      .rejects.toThrow('Bundle URL unavailable');
    const db = new Database(join(root, 'knowledge.db'), { readonly: true });
    try {
      expect(db.query('SELECT text FROM docs').all()).toEqual([{ text: 'revised' }]);
      expect(db.query('SELECT search_text FROM docs_fts').all()).toEqual([{ search_text: 'revised' }]);
      expect(db.query('SELECT dst FROM kg_edges').all()).toEqual([{ dst: 'bundle:research' }]);
    } finally { db.close(); }
  } finally { rmSync(userRoot, { recursive: true, force: true }); }
});

test('reject traversal, symlink escapes and Git storage', async () => {
  const base = mkdtempSync(join(tmpdir(), 'bundle-'));
  const userRoot = join(base, 'user');
  const root = join(userRoot, 'knowledge-bundles/research');
  try {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(base, 'outside.md'), 'private');
    symlinkSync(join(base, 'outside.md'), join(root, 'escape.md'));
    for (const path of ['../../../outside.md', 'escape.md']) {
      writeFileSync(join(root, 'bundle.yaml'), `sources: [{kind: document, path: ${path}}]`);
      await expect(refreshKnowledgeBundle('research', { userRoot })).rejects.toThrow('Outside bundle scope');
    }
    mkdirSync(join(base, '.git'));
    await expect(refreshKnowledgeBundle('research', { userRoot })).rejects.toThrow('Git');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('distinguishes wiki link references from belongs_to membership and allows root path "."', async () => {
  const userRoot = mkdtempSync(join(tmpdir(), 'bundle-'));
  try {
    const root = join(userRoot, 'knowledge-bundles/research');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'note.md'), 'orchid [[Botany]]');
    for (const kind of ['folder', 'obsidian'] as const) {
      writeFileSync(join(root, 'bundle.yaml'), `sources: [{kind: ${kind}, path: .}]`);
      await refreshKnowledgeBundle('research', { userRoot });
      const db = new Database(join(root, 'knowledge.db'), { readonly: true });
      try {
        expect(db.query("SELECT source_ref FROM docs WHERE source_ref = 'note.md'").all()).toEqual([{ source_ref: 'note.md' }]);
        expect(db.query("SELECT dst, relation FROM kg_edges WHERE src = 'bundle:research:note.md' ORDER BY dst").all()).toEqual([
          { dst: 'bundle:research', relation: 'belongs_to' },
          { dst: 'topic:Botany', relation: 'references' },
        ]);
      } finally { db.close(); }
    }
  } finally { rmSync(userRoot, { recursive: true, force: true }); }
});
