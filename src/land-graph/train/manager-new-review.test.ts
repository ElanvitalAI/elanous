import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { managerAct } from './manager-act.js';
import type { SuperviseAct } from './refusals.js';

test('a new review refusal after a quiet tick is requested without waiting an hour', async () => {
  const root = mkdtempSync(join(tmpdir(), 'new-review-'));
  const requests: string[] = [];
  const doors = { execute: async (task: { door: string }) => { requests.push(task.door); return 'requested'; }, escalate: () => 'sent' };
  const act: SuperviseAct = { act: 'repair', code: 'review-required', category: 'review', to: 'REVIEW-LOOP', step: 0, count: 1, prs: 1, prIds: [54411], hosts: [], reason: 'review required' };
  try {
    await managerAct(root, [], [], new Date('2026-12-24T10:20:00Z'), doors);
    await managerAct(root, [act], [{ code: 'review-required', count: 1 }], new Date('2026-12-24T10:21:00Z'), doors);
    await managerAct(root, [act], [{ code: 'review-required', count: 1 }], new Date('2026-12-24T10:22:00Z'), doors);
    expect(requests).toEqual(['review-request']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
