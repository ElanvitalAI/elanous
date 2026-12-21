// Test universe. Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd) is N/A.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMsgStore } from '../../../msg/msg-store.js';
import { liveOrganMail, observeCoordinatorOrgan } from '../../../kit/elan-organ/coordinator-observe.js';

test('TC routes judge evidence returns but still files review requests and crown directives', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coord-review-'));
  try {
    const path = join(root, 'msg.db');
    const store = openMsgStore(path);
    const request = { to: 'TC', kind: 'request', intent: 'decision' } as const;
    const evidence = { ...request, from: 'JUDGE-BUTLER', refs: ['evidence-command-missing:0.4.18:X:TC'] };
    const expected: number[] = [];
    try {
      const alert = store.post({ ...evidence, body: 'Evidence command missing for X.' });
      expect(alert.from).toBe('REVIEW-LOOP');
      expected.push(store.post({ ...request, from: 'REVIEW-LOOP', body: 'Please assign a reviewer.' }).id);
      expected.push(store.post({ ...evidence, crownDirective: 'directive', body: 'Please resolve X.' }).id);
    } finally { store.close(); }

    const filed: (number | string)[] = [];
    const observation = await observeCoordinatorOrgan({
      stateRoot: root, agentId: 'tc-super-agent',
      mail: { ...liveOrganMail(path), reply: () => {}, fileGoal: (cell, _title, _owner, id) => { filed.push(id); return cell; } },
    });
    expect(observation.mail?.lanes).toEqual({ 'cell-owner': 1 });
    expect(filed.sort()).toEqual(expected.sort());
  } finally { rmSync(root, { recursive: true, force: true }); }
});
