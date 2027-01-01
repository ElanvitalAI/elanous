import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { getTestStateRoot, setTestStateRoot } from '../nexus/paths.js';
import { approveReference, revokeReference, selectedReferenceText } from './approved-references.js';
import type { DesignBoard } from './design-model.js';

test('Node stores and reads Atelier references across database reopenings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'approved-references-node-'));
  try {
    const built = await Bun.build({ entrypoints: [resolve(import.meta.dir, 'approved-references.ts')], outdir: root, target: 'node', format: 'esm', naming: 'references.mjs' });
    expect(built.success).toBe(true);
    const script = `
      import assert from 'node:assert/strict';
      import { approveAtelierReference, approvedAtelierReferences, revokeAtelierReference } from ${JSON.stringify(pathToFileURL(join(root, 'references.mjs')).href)};
      const scope = { spaceId: 'space-a', projectRoot: '/project-a' };
      approveAtelierReference(scope, 'take-a', 'thumbnail', 'preview', '2026-12-26');
      approveAtelierReference(scope, 'take-a', 'thumbnail', 'updated', '2026-12-27');
      assert.deepEqual(approvedAtelierReferences(scope, 'thumbnail'), [{ id: 'take-a', preview: 'updated' }]);
      assert.deepEqual(approvedAtelierReferences({ ...scope, spaceId: 'other' }, 'thumbnail'), []);
      revokeAtelierReference(scope, 'take-a', 'thumbnail');
      assert.deepEqual(approvedAtelierReferences(scope, 'thumbnail'), []);
    `;
    const node = spawnSync('node', ['--input-type=module', '--eval', script], { encoding: 'utf8', env: { ...process.env, ELANOUS_NEXUS_DIR: root } });
    expect({ status: node.status, error: node.error?.message, stderr: node.status === 0 ? '' : node.stderr }).toEqual({ status: 0, error: undefined, stderr: '' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('selects approved examples by project, space and use, omitting revoked and missing boards', () => {
  const root = mkdtempSync(join(tmpdir(), 'approved-references-'));
  const previous = getTestStateRoot();
  setTestStateRoot(root);
  try {
    const scope = { spaceId: 'space-a', projectRoot: '/project-a' };
    const date = '2026-12-26T00:00:00.000Z';
    approveReference(scope, 'chosen', 'thumbnail', date);
    approveReference(scope, 'revoked', 'thumbnail', date);
    revokeReference(scope, 'revoked', 'thumbnail');
    approveReference(scope, 'missing', 'thumbnail', date);
    approveReference({ ...scope, projectRoot: '/project-b' }, 'other-project', 'thumbnail', date);
    approveReference({ ...scope, spaceId: 'space-b' }, 'other-space', 'thumbnail', date);
    approveReference(scope, 'other-use', 'newsletter', date);
    approveReference(scope, 'unreadable', 'thumbnail', date);
    approveReference(scope, 'screen-example', 'screen', date);
    const boards = new Map<string, DesignBoard>(['chosen', 'revoked', 'other-project', 'other-space', 'other-use', 'screen-example'].map(id => [id, {
      id,
      title: id === 'chosen' ? 'Violet heron' : id,
      themeTokens: { accent: id === 'chosen' ? '#9171ad' : id },
      frames: [],
    } as unknown as DesignBoard]));
    const actual = selectedReferenceText(scope, 'thumbnail', id => {
      if (id === 'unreadable') throw new Error('read failed');
      return boards.get(id);
    });
    expect(actual.used).toEqual([{ id: 'chosen', title: 'Violet heron' }, { id: 'screen-example', title: 'screen-example' }]);
    expect(actual.missing).toEqual(['unreadable', 'missing']);
    expect(actual.text).toContain('Violet heron');
    expect(actual.text).toContain('#9171ad');
    for (const excluded of ['revoked', 'missing', 'other-project', 'other-space', 'other-use']) expect(actual.text).not.toContain(excluded);
  } finally {
    setTestStateRoot(previous ?? null);
    rmSync(root, { recursive: true, force: true });
  }
});