import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('MOBILE-CHAT-REVIEW-PWA switches chats, renders media, sends one line and approves at phone width', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'mobile-chat-review-'));
  try {
    const result = await runSimWorlds({
      worldId: 'pwa', only: 'MOBILE-CHAT-REVIEW-PWA', engine: 'legacy',
      seed: 1, stateRoot, runId: 'mobile-chat-review', isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios).toHaveLength(1);
    const row = result.scenarios[0]!;
    expect(row).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
    const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'pwa.mobile-chat-review.done-when',
      data: { initialChat: true, switchedChat: true, image: true, screenshot: true, prompt: true, reply: true, approval: true },
    }));
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 15_000);
