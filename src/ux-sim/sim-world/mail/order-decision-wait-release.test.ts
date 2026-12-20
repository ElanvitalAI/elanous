import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { join, sep } from 'node:path';
import { runSimWorlds } from '../kernel.js';

import { setElanousConfigDir, resetElanousConfigDir, getElanousConfigDirOverride } from '../../../elanous-config-dir.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { addItem, listChecklist, swapOwnerIf, unassignItem } from '../../../release-loop/checklist.js';
import { workingBoardVersion } from '../../../release-loop/working-version.js';
import { workNext } from '../../../steward/space/work-next.js';
import { answered, sweepDecisionOrders } from '../../../kit/hand-stuck/orders.js';
import { isSupplyReadyCell } from '../../../kit/supply-ready/index.js';

test('ORDER-DECISION-WAIT-RELEASE', async () => {
  const stateRoot = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? join(sep, 'tmp') : tmpdir(), 'decision-order-'));
  try {
    const summary = await runSimWorlds({ worldId: 'mail', only: 'ORDER-DECISION-WAIT-RELEASE',
      stateRoot, runId: 'decision-order', seed: 1, engine: 'legacy', expectBaseFile: null, isolate: 'inline' });
    expect(summary.scenarios).toMatchObject([{ verdict: 'pass' }]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('early answers and new claims stay owned, a late reply returns busy-hand work to supply', () => {
  const root = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? join(sep, 'tmp') : tmpdir(), 'decision-edges-'));
  const previous = getElanousConfigDirOverride();
  setElanousConfigDir(root);
  const store = new MsgStore(join(root, 'mail.db'));
  try {
    const version = workingBoardVersion(), seat = 'HAND-01';
    const raise = (id: string, reason: string) => {
      addItem(version, { id, title: id, owner: seat, doneCriterion: 'Approved' });
      return store.post({ from: seat, to: 'TC', kind: 'request', body: id, refs: [`cell:${id}`, `block:${id}`, `reason:${reason}`] });
    };
    const early = raise('EARLY', 'APPROVAL_PENDING');
    expect(early.deadlineAt).toBeDefined();
    store.recordReceipt({ messageId: early.id, recipient: early.to, state: 'rejected', source: 'cli', reason: 'Declined' });
    const late = raise('LATE', 'DEPENDENCY_WAIT');
    store.recordReceipt({ messageId: late.id, recipient: late.to, state: 'seen', source: 'cli' });
    raise('STALE', 'HUMAN_DECISION');
    unassignItem(version, 'STALE');
    swapOwnerIf(version, 'STALE', { expectedOwner: null, to: seat, actor: seat, reason: 'New claim' });
    const read = () => listChecklist(version).items.find(i => i.id === 'LATE')!;
    const tick = () => sweepDecisionOrders(store, [{ seat, idle: false }], Date.now() + 31 * 60_000, () => 0);
    expect(tick()).toEqual([{ id: late.id, action: 'released', wake: 0 }]);
    expect(isSupplyReadyCell(read())).toBeFalse();
    store.append({ from: late.to, to: seat, replyTo: late.id, kind: 'reply', body: 'Proceed' });
    expect(tick()).toEqual([{ id: late.id, action: 'priority' }]);
    expect(read().priority).toBe('P0');
    expect(read().owner).toBeUndefined();
    expect(isSupplyReadyCell(read())).toBeTrue();
    expect(tick()).toEqual([]);
  } finally {
    store.close();
    if (previous) setElanousConfigDir(previous); else resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const scene of ['open PR', 'receipt before write', 'reply after write', 'retry wakes', 'busy re-offer', 'external claim'] as const) {
  test(`decision order interleaving · ${scene}`, () => {
    const root = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? join(sep, 'tmp') : tmpdir(), 'order-race-'));
    const previous = getElanousConfigDirOverride();
    setElanousConfigDir(root);
    const store = new MsgStore(join(root, 'mail.db'));
    try {
      const version = workingBoardVersion(), seat = 'HAND-01', cell = 'WAIT-ORDER';
      addItem(version, { id: cell, title: cell, owner: seat, doneCriterion: 'Approved' });
      const order = store.post({ from: seat, to: 'TC', kind: 'request', body: cell,
        refs: [`cell:${cell}`, `block:${cell}`, 'reason:HUMAN_DECISION'] });
      const now = Date.parse(order.deadlineAt!) + 1;
      const read = () => listChecklist(version).items.find(i => i.id === cell)!;
      const reply = () => store.append({ from: order.to, to: seat, replyTo: order.id, kind: 'reply', body: 'Proceed' });
      const signals: string[] = [];
      const tick = (status = 0, check = answered) => sweepDecisionOrders(store, [{ seat, idle: scene !== 'busy re-offer' }], now,
        (target, key, line) => { signals.push(`${target}/${key} ${line}`); return status; }, check);
      if (scene === 'receipt before write') {
        let reads = 0;
        expect(tick(0, (db, id) => {
          const result = answered(db, id);
          if (++reads === 1) db.recordReceipt({ messageId: id, recipient: order.to, state: 'accepted', source: 'cli' });
          return result;
        })).toEqual([]);
        expect(read().owner).toBe(seat);
        expect(read().evidence).toBeFalsy();
        expect(signals).toEqual([]);
      } else if (scene === 'reply after write') {
        let injected = false;
        expect(tick(0, (db, id) => {
          if (!injected && !read().owner) { injected = true; reply(); }
          return answered(db, id);
        })).toEqual([{ id: order.id, action: 'reclaimed', wake: 0 }]);
        expect(read().owner).toBe(seat);
        expect(signals[0]).toContain(`${seat}/${cell} `);
        expect(tick()).toEqual([]);
      } else if (scene === 'retry wakes') {
        for (const action of ['released', 'reclaimed']) {
          if (action === 'reclaimed') reply();
          expect(tick(1)).toEqual([{ id: order.id, action, wake: 1 }]);
          expect(read().owner).toBe(action === 'released' ? undefined : seat);
          expect(tick()).toEqual([{ id: order.id, action, wake: 0 }]);
          expect(tick()).toEqual([]);
          expect(signals.at(-1)).toBe(signals.at(-2));
        }
        expect(signals).toHaveLength(4);
      } else if (scene === 'busy re-offer') {
        expect(tick(1)).toEqual([{ id: order.id, action: 'released', wake: 1 }]);
        reply();
        expect(tick(1)).toEqual([{ id: order.id, action: 'priority' }]);
        expect(read().priority).toBe('P0');
        expect(isSupplyReadyCell(read())).toBeTrue();
        expect(tick(1)).toEqual([{ id: order.id, action: 'reoffered', wake: 1 }]);
        expect(tick()).toEqual([{ id: order.id, action: 'reoffered', wake: 0 }]);
        expect(tick()).toEqual([]);
        expect(signals).toHaveLength(3);
        expect(signals[1]).toContain(`${seat}/${cell} Decision order msg#${order.id} answered`);
        expect(signals[2]).toBe(signals[1]);
      } else if (scene === 'external claim') {
        tick();
        expect(isSupplyReadyCell(read())).toBeFalse();
        swapOwnerIf(version, cell, { expectedOwner: null, to: 'HAND-02', actor: seat, reason: 'External assignment' });
        tick();
        expect(read().owner).toBe('HAND-02');
        unassignItem(version, cell);
        tick();
        expect(isSupplyReadyCell(read())).toBeTrue();
        reply();
        expect(tick()).toEqual([]);
        expect(read().owner).toBeUndefined();
      } else {
        tick();
        addItem(version, { id: 'NEXT-READY', title: 'Next', doneCriterion: 'Done' });
        const next = workNext(seat, { version, now: () => now, cells: () => listChecklist(version).items,
          scopeOf: () => 'TC', lastActiveMs: () => undefined, ownPrCells: () => [{ pr: 123, cell }],
          swap: (id, input) => swapOwnerIf(version, id, input), record: () => {} });
        expect(next).toMatchObject({ code: 0, cell: { id: 'NEXT-READY' } });
        expect(listChecklist(version).items.find(i => i.id === 'NEXT-READY')?.owner).toBe(seat);
      }
    } finally {
      store.close();
      if (previous) setElanousConfigDir(previous); else resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
