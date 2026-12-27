import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrInfo } from '../land-graph.js';
import { queueHeadMoves } from './head-move.js';

test('only the front of the line is asked about; a green one among it goes first; a finished turn asks nothing (CLASH-SHORT-TURN)', () => {
  const root = mkdtempSync(join(tmpdir(), 'short-turn-'));
  try {
    const prs = Array.from({ length: 200 }, (_, i) => ({ number: i + 1, head: String(i).padStart(40, '0'), headRef: `b${i}`, headMove: 'CONFLICTING', state: 'OPEN', base: 'main', title: 'a change', draft: false }) as unknown as PrInfo);
    const asked: number[] = [], sent: number[] = [], main = 'f'.repeat(40);
    const turn = (free: number) => queueHeadMoves(root, prs, 1_000_000, new Set(), p => { asked.push(p.number); return p.number === 200; },
      p => { if (sent.length >= free) return null; sent.push(p.number); return 'job'; }, main, p => p.number === 195, p => 200 - p.number, free);
    turn(0); expect([asked, sent]).toEqual([[], []]);
    turn(2);
    expect(sent).toEqual([195, 199]);      // the green one, then the smallest; 200 is busy
    expect(asked.length).toBeLessThan(20); // not-policy: of two hundred
  } finally { rmSync(root, { recursive: true, force: true }); }
});
