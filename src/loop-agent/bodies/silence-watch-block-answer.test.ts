import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { withPolicies } from '../policy-context.js';
import { liveDeps } from './silence-watch.js';

for (const seed of [1, 2]) test(`automatic block answer does not answer a request, seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), `heart-${seed}-`));
  try {
    const db = join(root, 'mail.db');
    const store = new MsgStore(db);
    const request = store.post({ from: 'OP', to: 'TC', body: 'request', intent: 'request', kind: 'request', needsAck: true });
    store.post({ from: 'TC', to: 'OP', body: 'automatic', replyTo: request.id, refs: ['block-answer:cell-1'] });
    store.close();
    const policies = (readGraphFile(join(import.meta.dir, '../../../graphs/triggers/silence-watch-agent.yaml')) as { body: { policies: Record<string, number> } }).body.policies;
    const rows = await withPolicies(policies, async () => liveDeps(root, 'SILENCE-WATCH', db).overdue(new Date(Date.now() + 60 * 60_000), 30));
    expect(rows?.map(row => row.id)).toContain(request.id);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
