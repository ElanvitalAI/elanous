import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { refreshKnowledgeBundle } from '../../../knowledge/knowledge-bundle.js';
import { loadKindVectors, cosine } from '../../../domains/knowledge.js';
import { hashEmbed } from '../../../domains/knowledge-hash-embed.js';
import type { SimWorldScenario } from '../types.js';

export async function verifyBundle(userRoot: string) {
  const root = join(userRoot, 'knowledge-bundles', 'research');
  mkdirSync(join(root, 'folder'), { recursive: true });
  mkdirSync(join(root, 'vault'), { recursive: true });
  writeFileSync(join(root, 'bundle.yaml'), `sources:
  - {kind: document, path: brief.txt}
  - {kind: folder, path: folder}
  - {kind: obsidian, path: vault}
  - {kind: url, url: https://example.invalid/news}
`);
  writeFileSync(join(root, 'brief.txt'), 'quartz');
  writeFileSync(join(root, 'folder/a.md'), 'saffron');
  writeFileSync(join(root, 'folder/b.md'), 'juniper');
  writeFileSync(join(root, 'folder/c.md'), 'cobalt');
  writeFileSync(join(root, 'vault/note.md'), 'orchid [[Botany]]');
  writeFileSync(join(root, 'vault/ignore.txt'), 'ignored');
  const requests: string[] = [];
  const result = await refreshKnowledgeBundle('research', { userRoot, fetchUrl: async url => {
    requests.push(url);
    return new Response('topaz');
  } });
  assert.deepEqual(requests, ['https://example.invalid/news']);
  assert.equal(result.documents, 6);
  assert.equal(result.chunks, 6);
  const runs = readdirSync(join(root, 'graph-runs', 'knowledge-bundle'));
  assert.equal(runs.filter(name => name.endsWith('.json')).length, 1);
  const db = new Database(join(root, 'knowledge.db'), { readonly: true });
  try {
    const vectors = loadKindVectors(db, 'reference', 'bundle:research');
    assert.equal(vectors.length, 6);
    for (const [ref, text] of Object.entries({
      'brief.txt': 'quartz', 'folder/a.md': 'saffron', 'folder/b.md': 'juniper', 'folder/c.md': 'cobalt',
      'vault/note.md': 'orchid [[Botany]]', 'https://example.invalid/news': 'topaz',
    })) {
      const row = vectors.find(item => item.source_ref === ref);
      assert.equal(row?.text, text);
      assert.ok(cosine(row!.vector, hashEmbed(text)) > 0.99);
      assert.deepEqual(db.query('SELECT source_ref FROM docs JOIN docs_fts USING(id) WHERE docs_fts MATCH ? ORDER BY bm25(docs_fts)').all(text.split(' ')[0]!), [{ source_ref: ref }]);
      assert.deepEqual(db.query("SELECT dst, relation FROM kg_edges WHERE source_ref=? AND dst='bundle:research'").all(ref), [{ dst: 'bundle:research', relation: 'belongs_to' }]);
    }
    assert.deepEqual(db.query("SELECT source_ref, relation FROM kg_edges WHERE dst='topic:Botany'").all(), [{ source_ref: 'vault/note.md', relation: 'references' }]);
  } finally { db.close(); }
  const rejectedRoot = join(userRoot, 'knowledge-bundles', 'rejected');
  mkdirSync(rejectedRoot);
  writeFileSync(join(rejectedRoot, 'bundle.yaml'), 'sources: [{kind: document, path: ../research/brief.txt}]');
  await assert.rejects(refreshKnowledgeBundle('rejected', { userRoot }), /Outside bundle scope/);
  mkdirSync(join(rejectedRoot, '.git'));
  await assert.rejects(refreshKnowledgeBundle('rejected', { userRoot }), /inside Git/);
  assert.equal(existsSync(join(rejectedRoot, 'knowledge.db')), false);
  return result;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KNOWLEDGE-BUNDLE',
  title: 'Refresh a user knowledge bundle across four indexes',
  async run(ctx) {
    const result = await verifyBundle(ctx.universeRoot);
    ctx.recorder.event('bundle.indexed', { ...result });
    return { ok: true };
  },
}];
