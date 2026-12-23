import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchGraphContract } from './capabilities.js';
import { createMemberStoreRegistry } from './capability-providers/member-store.js';
import { notifyReplay, pdfReplay, publishReplay, storeReplay } from '../ux-sim/sim-world/graph/action-nodes-idempotent.js';

for (const [name, replay] of Object.entries({ notify: notifyReplay, store: storeReplay, PDF: pdfReplay })) {
  test(`two ${name} executions point at one effect`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'action-replay-'));
    try {
      const { effects, receipts: [first, second] } = await replay(root);
      expect(effects).toBe(1);
      expect(first).toMatchObject({ status: 'done', evidence: { idempotencyKey: expect.any(String) } });
      expect(second).toEqual(first);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('publish timeout after commit replays the original deployment in both receipts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'action-publish-'));
  try {
    const { effects, timedOut, committed, keys, receipts: [first, second] } = await publishReplay(root);
    expect(timedOut).toBe('failed');
    expect(committed).toBeString();
    expect(effects).toBe(1);
    expect(keys).toHaveLength(3);
    expect(keys.every(key => key === first?.evidence?.idempotencyKey)).toBe(true);
    expect(second).toEqual(first);
    expect(first).toMatchObject({
      status: 'done',
      result: { publishNotice: expect.stringMatching(/^공개 링크로 배포했습니다: https?:\/\//) },
      evidence: { idempotencyKey: expect.any(String), effectId: committed },
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('delayed retry of write A after subsequent write B does not overwrite B', async () => {
  const root = mkdtempSync(join(tmpdir(), 'action-store-delayed-retry-'));
  try {
    const registry = createMemberStoreRegistry({ root });
    const upsert = (screens: string[], idempotencyKey: string, target = registry) => {
      const payload = {
        op: 'upsert', collection: 'member-app-slots', owner: 'member-a', ownerScoped: true, key: 'slot-1',
        value: { id: 'slot-1', screens }, idempotencyKey,
      };
      return dispatchGraphContract('store.write@1', {
        graphId: 'member-app', runId: 'run-delayed-retry', nodeId: 'slot', verifiedOwnerId: 'member-a',
        input: { context: { memberId: 'member-a' } },
        nodeInput: { ...payload, __validatedWrite: structuredClone(payload) }, outputs: {},
      }, target);
    };
    const read = (target = registry) => dispatchGraphContract('store.read@1', {
      graphId: 'member-app', runId: 'run-delayed-retry', nodeId: 'read', verifiedOwnerId: 'member-a',
      input: { context: { memberId: 'member-a' } },
      nodeInput: { op: 'get', collection: 'member-app-slots', ownerScoped: true, key: 'slot-1' }, outputs: {},
    }, target);
    const journalRows = () => readFileSync(
      join(root, `member-${createHash('sha256').update('member-a').digest('hex')}.jsonl`),
      'utf8',
    ).trim().split('\n').length;

    const writeA = await upsert(['a'], 'write-a-1');
    expect(writeA).toMatchObject({ ok: true, result: { screens: ['a'] } });
    const writeB = await upsert(['b'], 'write-b-1');
    expect(writeB).toMatchObject({ ok: true, result: { screens: ['b'] } });
    expect(await read()).toMatchObject({ ok: true, result: { screens: ['b'] } });

    const restarted = createMemberStoreRegistry({ root });
    const delayedRetryA = await upsert(['a'], 'write-a-1', restarted);
    expect(delayedRetryA).toEqual(writeA);
    expect(journalRows()).toBe(2);
    expect(await read(restarted)).toMatchObject({ ok: true, result: { screens: ['b'] } });

    const newWriteA = await upsert(['a'], 'write-a-2', restarted);
    expect(newWriteA).toMatchObject({ ok: true, result: { screens: ['a'] } });
    expect(newWriteA.evidence?.idempotencyKey).not.toBe(writeA.evidence?.idempotencyKey);
    expect(journalRows()).toBe(3);
    expect(await read(restarted)).toMatchObject({ ok: true, result: { screens: ['a'] } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
