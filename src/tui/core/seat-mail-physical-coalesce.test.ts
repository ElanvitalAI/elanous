import { describe, expect, test } from 'bun:test';
import { createNextTuiQueue } from './queue.js';

describe('seat-mail physical coalescing', () => {
  test('five messages occupy one slot and drain individually in priority order', () => {
    const queue = createNextTuiQueue({ log: () => {} });
    queue.enqueueNotice('ordinary', 'seat-mail', { msgId: 201 });
    queue.enqueueNotice('passive', 'seat-mail', { msgId: 202, passive: true });
    queue.enqueueNotice('urgent', 'seat-mail', { msgId: 203, urgent: true });
    queue.enqueueNotice('crown', 'seat-mail', { msgId: 204, mailRank: 0 });
    queue.enqueueNotice('proxy', 'seat-mail', { msgId: 205, mailRank: 1 });

    expect(queue.items.filter((item) => item.source === 'seat-mail')).toHaveLength(1);
    const drained = queue.drainNotices();
    if (drained.kind !== 'notices') throw new Error('expected a notice bundle');
    expect(drained.notices.map((notice) => notice.msgId)).toEqual([204, 205, 203, 201, 202]);
    expect(drained.notices.map((notice) => notice.text)).toEqual(['crown', 'proxy', 'urgent', 'ordinary', 'passive']);
  });

  test('two distinct messages occupy one physical slot and drain as distinct notices', () => {
    const queue = createNextTuiQueue();
    queue.enqueueNotice('first body', 'seat-mail', { msgId: 101, digest: '#101 first', passive: true });
    queue.enqueueNotice('urgent body', 'seat-mail', { msgId: 102, digest: '#102 urgent', urgent: true });

    expect(queue.items.filter((item) => item.source === 'seat-mail')).toHaveLength(1);
    const drained = queue.drainNotices();
    if (drained.kind !== 'notices') throw new Error('expected a notice bundle');
    expect(drained.notices.map((notice) => notice.msgId).sort()).toEqual([101, 102]);
    expect(drained.notices.find((notice) => notice.msgId === 101)?.text).toBe('first body');
    expect(drained.notices.find((notice) => notice.msgId === 102)?.text).toBe('urgent body');
  });
});
