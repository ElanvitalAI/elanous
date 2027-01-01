import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createEventRulesApi } from './event-rules.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function computer() {
  const root = mkdtempSync(join(tmpdir(), 'portable-rules-')); roots.push(root);
  const api = createEventRulesApi({ dir: root, root, hands: {} as never });
  const send = (body: object) => api.owner(new Request('http://localhost/', { method: 'POST', body: JSON.stringify(body) }));
  return { api, send };
}
function alter(file: string, change: (payload: { rules: Record<string, unknown>[] }) => void): string {
  const envelope = JSON.parse(file), payload = JSON.parse(envelope.payload); change(payload);
  envelope.payload = JSON.stringify(payload); envelope.checksum = createHash('sha256').update(envelope.payload).digest('hex');
  return JSON.stringify(envelope);
}

test('import validates the whole file, selection and duplicate choices without partial writes', async () => {
  const a = computer(), b = computer();
  try {
    await a.send({ do: 'add', rule: { name: 'One', trigger: 'server', action: 'notify' } });
    await a.send({ do: 'add', rule: { name: 'Two', trigger: 'inside', inside: 'job_done', action: 'keep' } });
    const file = await (await a.send({ do: 'export-settings' })).text();
    for (const changed of [alter(file, p => { p.rules[1]!.extra = true; }), alter(file, p => { p.rules[1]!.action = 'unknown'; })]) {
      const response = await b.send({ do: 'import-settings', file: changed, selection: [{ index: 0, duplicate: 'both' }] });
      expect(response.status).toBe(400);
      expect((await response.json() as { error: string }).error).toMatch(/Unknown field: rules\[1\].extra|unknown action/);
    }
    for (const selection of [[{ index: 0, duplicate: 'both' }, { index: 0, duplicate: 'both' }], [{ index: 5, duplicate: 'skip' }], [{ index: 0, duplicate: 'unknown' }]]) {
      expect((await b.send({ do: 'import-settings', file, selection })).status).toBe(400);
    }
    expect(((await (await b.api.owner(new Request('http://localhost/'))).json()) as { rules: unknown[] }).rules).toHaveLength(0);
    expect(((await (await b.send({ do: 'import-settings', file, selection: [] })).json()) as { imported: unknown[] }).imported).toHaveLength(0);
    const selected = await (await b.send({ do: 'import-settings', file, selection: [{ index: 0, duplicate: 'both' }] })).json() as { imported: { rule: { on: boolean; tried: boolean } }[] };
    expect(selected.imported).toHaveLength(1); expect(selected.imported[0]!.rule.on).toBe(false); expect(selected.imported[0]!.rule.tried).toBe(false);
    expect((await b.send({ do: 'preview-settings', file: 'x'.repeat(1_000_001) })).status).toBe(400); // not-policy: one byte above portable file limit
  } finally { a.api.stop(); b.api.stop(); }
});
