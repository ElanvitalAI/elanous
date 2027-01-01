import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LogStore, logsDbPath } from '../../mss/logging/log-store.js';
import { handleDesignDocs } from './design-docs.js';

test('editing an approved document moves it to review and records the save and stale refusal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'design-landing-'));
  const old = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR = join(root, 'state');
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  try {
    writeFileSync(join(root, 'note.md'), '---\nstatus: approved\n---\nOriginal');
    const where = { resolveRepository: () => ({ repoRoot: root, repoSource: 'project' as const }) };
    const request = (method: string, operation: string, body?: string) => handleDesignDocs(new Request('http://localhost/v1/design/docs?path=note.md', {
      method, headers: { 'x-design-operation-id': operation }, body,
    }), where);
    const opened = await (await request('GET', 'open')).json() as { version: string; text: string };
    const input = JSON.stringify({ text: `${opened.text}!`, version: opened.version });
    const saved = await (await request('PUT', 'save', input)).json() as { ok: boolean; movedToReview?: boolean; text?: string };
    expect(saved.ok).toBe(true);
    expect(saved.movedToReview).toBe(true);
    expect(saved.text).toBe('---\nstatus: review\n---\nOriginal!');
    expect(readFileSync(join(root, 'note.md'), 'utf8')).toBe('---\nstatus: review\n---\nOriginal!');
    const refused = await request('PUT', 'stale', input);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ ok: false, reason: 'changed' });
    const store = LogStore.openReadOnly(logsDbPath());
    try {
      const rows = store.query({ exactCategories: ['design'], limit: 100 }).map(row => ({ event: row.event, ...JSON.parse(String(row.data)) })); // source: #66981
      expect(rows.filter(row => row.event === 'design.docs.saved')).toHaveLength(1);
      expect(rows.filter(row => row.event === 'design.docs.refused')).toMatchObject([{ path: 'note.md', reason: 'changed', outcome: 'refused' }]);
      expect(JSON.stringify(rows)).not.toContain('Original');
    } finally { store.close(); }
  } finally {
    if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
    if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
    rmSync(root, { recursive: true, force: true });
  }
});
