import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDailyHoles } from './daily-holes.js';

test('daily checks hand off each advisory once and recover a failed handoff across midnight', async () => {
  const root = mkdtempSync(join(tmpdir(), 'daily-holes-'));
  try {
    const lockfile = join(root, 'bun.lock');
    writeFileSync(lockfile, '{"packages":{"a":["a@1.0.0"],"b":["b@2.0.0"]}}');
    let calls = 0;
    const request = async () => { calls++; return Response.json({ results: [{ vulns: [{ id: 'GHSA-1' }, { id: 'GHSA-2' }] }, { vulns: [{ id: 'GHSA-1' }] }] }); };
    const input = { lockfile, stateRoot: root, now: new Date('2026-12-20T09:00:00Z'), request };
    // A damaged card store is never overwritten; the receipt survives that interruption.
    const cardPath = join(root, 'task-agent-actions.json');
    writeFileSync(cardPath, 'broken');
    await expect(runDailyHoles(input)).rejects.toThrow();
    expect(calls).toBe(1);
    expect(readFileSync(cardPath, 'utf8')).toBe('broken');
    rmSync(cardPath);
    await runDailyHoles({ ...input, now: new Date('2026-12-21T09:00:00Z'), request: async () => { throw new Error('network'); } }).catch(() => {});
    let cards = Object.values(JSON.parse(readFileSync(cardPath, 'utf8')).tasks) as Array<{ text: string }>;
    expect(cards.length).toBe(2);
    expect(cards.filter(card => card.text.includes('GHSA-1')).length).toBe(1);
    expect(cards.find(card => card.text.includes('GHSA-1'))?.text).toContain('a@1.0.0, b@2.0.0');
    await Promise.all([runDailyHoles(input), runDailyHoles(input)]);
    expect(calls).toBe(1);
    await runDailyHoles({ ...input, now: new Date('2026-12-21T09:00:00Z') });
    expect(calls).toBe(2);
    cards = Object.values(JSON.parse(readFileSync(cardPath, 'utf8')).tasks);
    expect(cards.length).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
