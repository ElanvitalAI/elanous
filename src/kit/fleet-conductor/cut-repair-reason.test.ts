import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures } from '../failure-inbox/index.js';
import { cutReason } from './cut-body.js';
import { run } from '../../ux-sim/sim-world/fleet/GOAL-CUT-BODY-GOES-ON-PROOF.js';

test('a short end keeps its words, a long one only the words that named the cut', () => {
  expect(cutReason('agent exited with code 1: max turns')).toBe('agent exited with code 1: max turns');
  expect(cutReason('max turns then tool budget spent')).toBe('max turns then tool budget spent');
  expect(cutReason(`stopped: ${'x'.repeat(5000)} tool budget spent`)).toBe('tool budget');
  expect(cutReason(`continue cap ${'9'.repeat(1000)} spent`)).toHaveLength(160);
  expect(cutReason('\u001b[31mmax\u0007 turns\u001b[0m\n')).toBe('max turns');
  expect(cutReason('ordinary failure\n[last-answer] max turns')).toBeNull();
  expect(cutReason('')).toBeNull();
});

test('a key inside a short end is masked', () => {
  const secret = 'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789';
  expect(cutReason(`stopped: wallclock-cap ${secret}`)).toStartWith('stopped: wallclock-cap ');
  expect(cutReason(`stopped: wallclock-cap ${secret}`)).not.toContain(secret);
});

test('saved cuts and repair report hold a safe, short reason of each end', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cut-reasons-'));
  try {
    const secret = 'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789';
    const r = await run(root, ['agent exited: max turns', `stopped: wallclock-cap ${secret} ${'x'.repeat(5000)}\u001b[31m`, 'stopped: goal timeout']);
    const report = JSON.stringify(failures(root).filter(row => row.ref === 'CUT-CELL'));
    expect(r.goal.cuts?.map(c => c.reason)).toEqual(['agent exited: max turns', 'wallclock-cap', 'stopped: goal timeout']);
    for (const [i, reason] of ['agent exited: max turns', 'wallclock-cap', 'stopped: goal timeout'].entries()) {
      const c = r.goal.cuts![i]!;
      expect(report).toContain(`turn or time limit: ${reason} (${c.brain ?? 'brain unknown'} on ${c.host}, saved ${c.head.slice(0, 12)}`);
    }
    expect(JSON.stringify(r.goal.cuts)).not.toContain(secret);
    expect(report).not.toContain(secret);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
