import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgeEvidenceRerequestLever } from './rx-levers-live.js';
import type { OwedRx } from './rx-actor.js';

const now = new Date('2026-12-23T12:00:00Z');
const rx = { id: 'tc:conductor:judge@1', organ: 'tc', verify: 'stage_throughput:judge > 0' } as OwedRx;

test('only fresh signable cells are requested, and invalid reads never succeed', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-rerequest-'));
  try {
    const posts: string[] = [], signs: string[] = [];
    const lever = judgeEvidenceRerequestLever(root, (_k, _to, body) => posts.push(body), 'DSP', (_k, cell) => signs.push(cell));
    expect(lever(rx, now).ok).toBe(false);
    const file = join(root, 'last-tick.json');
    writeFileSync(file, '{broken');
    expect(lever(rx, now).ok).toBe(false);
    const queue = [{ lane: 'butler', reason: 'signable', cell: 'OK-1' }, { lane: 'butler', reason: 'signable', cell: 'OK-1' },
      { lane: 'jud', reason: 'hold', cell: 'HOLD-1' }, { lane: 'evidence', reason: 'missing', cell: 'MISSING-1' }];
    for (const at of ['unknown', '2026-12-23T11:30:00Z', '2026-12-23T12:00:01Z']) {
      writeFileSync(file, JSON.stringify({ at, queue }));
      expect(lever(rx, now).ok).toBe(false);
    }
    writeFileSync(file, JSON.stringify({ at: now.toISOString(), queue }));
    expect(lever(rx, now).ok).toBe(true);
    expect(signs).toEqual(['OK-1']);
    expect(posts.length).toBe(1);
    writeFileSync(file, JSON.stringify({ at: now.toISOString(), queue: [] }));
    expect(lever(rx, now).ok).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
