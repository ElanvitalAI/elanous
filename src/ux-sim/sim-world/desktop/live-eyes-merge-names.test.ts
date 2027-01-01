import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { world } from './LIVE-EYES-TALK.js';

test('the real live talk door keeps filtered names and the newer no-key explanation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-eyes-merge-'));
  const named = world(join(root, 'named'), { names: async () => ['릴리스', 'private@example.com'] });
  const talk = await named.press();
  try {
    const deadline = Date.now() + 8000;
    while (named.posted.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(named.posted).toHaveLength(1);
    const instructions = String(named.posted[0]!.body.session.instructions);
    expect(instructions).toContain('["릴리스"]');
    expect(instructions).not.toContain('private@example.com');
    const noKey = world(join(root, 'no-key'), { keyed: false });
    const answer = await noKey.client.fetchJson<{ ok: boolean; why: string; message: string }>('', { method: 'POST', body: JSON.stringify({ do: 'start', sdp: 'v=0 offer', names: ['릴리스'] }) });
    expect(answer.ok).toBe(false);
    expect(answer.why).toBe('no-key');
    expect(typeof answer.message).toBe('string');
    expect(answer.message).toMatch(/\S/);
  } finally {
    talk.end();
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
