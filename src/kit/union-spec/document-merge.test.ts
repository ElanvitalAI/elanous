import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runUnionDocument } from './document.js';

const doc = (topology: unknown, bodies: unknown) => JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'merge-proof' }, spec: { goal: 'Explain', bodies, topology, failure: { retry: 0 } } });

test('document passes member and part through the blackboard launcher', async () => {
  const calls: unknown[] = [];
  const result = await runUnionDocument(doc({ pattern: 'blackboard', tasks: ['first'], workers: [{ name: 'Ada', body: 'maker' }], claimFor: '1s' }, { maker: { needs: { verbs: ['make'] } } }), {
    now: () => 0, record() {}, async launch(_request, _signal, _lifecycle, member, part) {
      calls.push([member, part]);
      return { ok: true, output: '{"answer":"done","shared":[]}' };
    },
  });
  expect(result.record.endReason).toBe('done');
  expect(calls).toEqual([['Ada', 'first']]);
});

test('document book preserves long material for a later reading stage', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-document-merge-'));
  try {
    const material = `${'x'.repeat(6001)}\nlast fact`;
    let prompt = '';
    const result = await runUnionDocument(doc({ pattern: 'sequential', stages: [{ name: 'first', body: 'maker' }, { name: 'second', body: 'reader' }] }, { maker: { needs: { verbs: ['make'] } }, reader: { needs: { verbs: ['make'], tools: ['read'] } } }), {
      book: { root }, now: () => 0, record() {}, async launch({ task }) {
        if (task.taskId.includes(':first#')) return { ok: true, output: material };
        if (task.taskId.includes(':second#')) prompt = task.prompt;
        return { ok: true, output: 'done' };
      },
    });
    expect(result.record.endReason).toBe('done');
    const row = JSON.parse(prompt.split('Results of the stages before this one.')[1]!.split('DATA: ')[1]!.split('\n\n')[0]!)[0];
    expect(row.stage).toBe('first');
    expect(row.file.startsWith(join(root, 'union-runs') + '/')).toBe(true);
    expect(readFileSync(row.file, 'utf8')).toBe(material);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
