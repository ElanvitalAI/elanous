// ELANOUS-BROWSER-KR-DOCS-2 — downloaded HWP documents feed live browser work.
// A browser worker spawned for a Korean RFP page runs the kr-docs world verb
// (download → read → summarize → sheet) and the worker registry collects an
// inline chat summary plus the checklist sheet as a hashed artifact.
import { describe, expect, test } from 'bun:test';
import { copyFile, readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { runKrDocsWorker } from './browser-worker.js';
import { WorkerRegistryStore } from './store.js';
import { readHangulRfp, type KrDocsEffects } from '../../browser-world/kr-docs.js';
import { parseWorldPolicy } from '../../browser-world/policy.js';

const fixture = resolve(import.meta.dir, '../../../test/fixtures/kr-docs/nurion-rfp.hwp');
const page = 'https://nurion.example/fair/rfp';
const requirement = '행사 운영 계획서';
const policy = parseWorldPolicy();

const krDocsEffects = (): Partial<KrDocsEffects> => ({
  async download(url, dir) {
    const path = join(dir, 'nurion-rfp.hwp');
    await copyFile(fixture, path);
    return { path, filename: 'nurion-rfp.hwp' };
  },
  read: path => readHangulRfp(path, policy.krDocs!.timeoutMs, policy.krDocs!.maxBytes),
  async summarize(_prompt, markdown) {
    if (!markdown.includes(requirement)) throw new Error('the real HWP text was not read');
    return JSON.stringify({ summary: 'Nurion Fair seeks an event operator.', rows: [{ item: 'Submit an operations plan', evidence: requirement }] }, null, 2);
  },
});

describe('ELANOUS-BROWSER-KR-DOCS-2: downloaded HWP feeds live browser work', () => {
  test('a browser worker collects an inline chat summary and a hashed checklist sheet from the downloaded HWP fixture', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'kr-docs-worker-'));
    const store = new WorkerRegistryStore(':memory:');
    try {
      const out = await runKrDocsWorker({
        store, id: 'kr-docs-worker-1', goal: 'Summarize the Nurion Fair RFP',
        url: page, attachmentUrl: new URL('nurion-rfp.hwp', page).href, title: 'Nurion Fair RFP',
        configDir: join(parent, 'config'), policy, effects: krDocsEffects(),
      });

      // Inline chat summary — the same report the world verb returns to chat.
      expect(out.ok).toBe(true);
      expect(out.summary).toContain('### RFP summary');
      expect(out.summary).toContain('Nurion Fair seeks an event operator.');
      expect(out.summary).toContain('```csv');
      expect(out.summary).toContain(`"Submit an operations plan","${requirement}","nurion-rfp.hwp"`);
      expect(out.handoff).toBe(true);

      // Checklist sheet artifact, hashed to its CSV content.
      expect(out.artifacts).toHaveLength(1);
      const sheet = out.artifacts![0]!;
      expect(sheet.path.endsWith('checklist.csv')).toBe(true);
      const csv = await readFile(sheet.path, 'utf8');
      expect(csv.split('\n')[0]).toBe('Checklist item,Evidence,Source file');
      expect(csv).toContain(`"Submit an operations plan","${requirement}","nurion-rfp.hwp"`);
      expect(sheet.sha256).toBe(createHash('sha256').update(csv, 'utf8').digest('hex'));

      // Registry: kind=browser worker reached terminal done with registered→result watch events.
      const row = store.getWorker('kr-docs-worker-1');
      expect(row?.kind).toBe('browser');
      expect(row?.actualState).toBe('done');
      const types = store.eventsSince(0).map(e => e.type);
      expect(types).toContain('registered');
      expect(types).toContain('result');
    } finally {
      store.close();
      rmSync(parent, { recursive: true, force: true });
    }
  });

  test('a failed download records the failure in the registry without a sheet artifact', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'kr-docs-worker-'));
    const store = new WorkerRegistryStore(':memory:');
    try {
      const out = await runKrDocsWorker({
        store, id: 'kr-docs-worker-2', goal: 'Summarize the Nurion Fair RFP',
        url: page, attachmentUrl: new URL('nurion-rfp.hwp', page).href,
        configDir: join(parent, 'config'), policy,
        effects: { async download() { throw Error('offline'); } },
      });
      expect(out.ok).toBe(false);
      expect(out.artifacts ?? []).toHaveLength(0);
      expect(out.issues.join(' ')).toContain('could not be downloaded');
      expect(store.getWorker('kr-docs-worker-2')?.actualState).toBe('failed');
    } finally {
      store.close();
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
