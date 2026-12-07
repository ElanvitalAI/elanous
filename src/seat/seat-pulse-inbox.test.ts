import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePulseInbox } from '../loops/op-pulse.js';
import { appendDiverted, pendingDiverted } from '../msg/diverted-mail.js';
import { RETRO_TURN_STALE_DROP_MS } from '../tui/self-wake-coach-feed.js';
import { createPulseInboxWatcher } from './seat-pulse-inbox.js';

test('a pending hourly retro rides the pulse only when the turn opens', () => {
  const root = mkdtempSync(join(tmpdir(), 'pulse-retro-'));
  try {
    const inboxPath = join(root, 'inbox.json');
    const at = '2026-12-06T10:11:00.000Z';
    writePulseInbox(inboxPath, { id: 'p1', window: at, at, body: 'Event pulse' });
    appendDiverted('retro-turn', { seat: 'OP', from: 'graph:op-hourly-retro', kind: 'retro', at, body: 'Bloom 4/5' }, root);
    let accept = false;
    const prompts: string[] = [];
    const watcher = createPulseInboxWatcher({
      inboxPath, consumedPath: join(root, 'consumed'), setTimer: () => 0, clearTimer: () => {},
      hourlyRetro: { seat: 'OP', staleAfterMs: RETRO_TURN_STALE_DROP_MS, root, now: () => Date.parse(at) },
      startTurnIfIdle: (prompt) => {
        prompts.push(prompt);
        return accept ? { opened: true, turnId: 'one' } : { opened: false, reason: 'NotIdle' };
      },
    });
    expect(watcher.poll()).toBe(false);
    expect(pendingDiverted('retro-turn', 'OP', root)).toHaveLength(1);
    accept = true;
    expect(watcher.poll()).toBe(true);
    expect(prompts).toEqual(['Event pulse\n\nBloom 4/5', 'Event pulse\n\nBloom 4/5']);
    expect(watcher.poll()).toBe(false);
    expect(pendingDiverted('retro-turn', 'OP', root)).toHaveLength(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
