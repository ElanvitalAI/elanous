import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OfficeHost } from '../office-fanout-job.js';
import { closeThreeBranches } from './branches-closed.js';

function makeHost(
  files: Record<string, string | { status: 'failed' | 'needs-human'; reason: string }>,
  visits: string[],
  published: { id: string; result: string }[],
): OfficeHost {
  const ids = ['Shop A', 'Shop B', 'Shop C'];
  return {
    owner: 'test',
    target: pc => ({ handle: pc.id, stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} }),
    ledger: async () => ids.map(id => ({ id, tags: ['shops'] })),
    plan: async task => [{ layer: 'cim', task, readOnly: true }],
    stopped: () => false,
    screenAdmission: async () => 'needs-human',
    remoteAct: async () => { throw Error('Unexpected screen access'); },
    subCaptain: async pc => {
      visits.push(pc.id);
      const entry = files[pc.id]!;
      if (typeof entry !== 'string') return { status: entry.status, reason: entry.reason };
      return { status: 'done', reason: 'Finished', file: entry };
    },
    guests: {
      fits: () => 3,
      owned: () => true,
      lock: {
        run: args => ({ status: 0, stdout: args[0] === 'list' ? `ID: 00000000-0000-0000-0000-00000000000${ids.indexOf(args[2]!) + 1}\n` : '' }),
        sh: command => ({ status: 0, stdout: command.includes('mkdir -p') ? 'got' : '' }),
        dir: 'sim-locks',
        ttlSec: 60,
      },
      wake: async () => true,
      sleep: async () => true,
      combine: async () => { throw Error('Unexpected combine'); },
    },
    publish: async (_receipt, output) => {
      published.push({ id: String((output as { id?: string }).id ?? ''), result: output.result });
    },
  };
}

describe('closeThreeBranches', () => {
  test('retains two shops when missing shop fails again on retry, then completes on second retry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'branches-closed-'));
    try {
      const a = join(dir, 'a.csv'), b = join(dir, 'b.csv'), c = join(dir, 'c.csv');
      writeFileSync(a, 'code,cash,card,total,date\nA,10,5,15,2026-12-30\n');
      writeFileSync(b, 'code,cash,card,total,date\nA,5,5,10,2026-12-30\n');
      writeFileSync(c, 'code,cash,card,total,date\nA,3,2,5,2026-12-30\n');
      const files: Record<string, string | { status: 'failed' | 'needs-human'; reason: string }> = {
        'Shop A': a,
        'Shop B': { status: 'failed', reason: 'Offline' },
        'Shop C': c,
      };
      const visits: string[] = [];
      const published: { id: string; result: string }[] = [];
      const host = makeHost(files, visits, published);

      const first = await closeThreeBranches('Close three shops', ['shops'], host, { date: '2026-12-30' });
      expect(first.status).toBe('failed');
      expect(first.card.includedCount).toBe(2);
      expect(published.at(-1)?.result).toContain('2 of 3 shops');
      expect(published.at(-1)?.result).toContain('A: 20.00');

      visits.length = 0;
      files['Shop B'] = { status: 'failed', reason: 'Still offline' };
      const second = await first.retryMissing('Shop B');
      expect(visits).toEqual(['Shop B']);
      expect(second.cardId).toBe(first.cardId);
      expect(second.card.includedCount).toBe(2);
      expect(published.at(-1)?.id).toBe(first.cardId);
      expect(published.at(-1)?.result).toContain('2 of 3 shops');
      expect(published.at(-1)?.result).toContain('A: 20.00');
      expect(published.at(-1)?.result).toContain('Shop B: Still offline');

      visits.length = 0;
      files['Shop B'] = b;
      const third = await second.card.retry!.run();
      expect(visits).toEqual(['Shop B']);
      expect(third.cardId).toBe(first.cardId);
      expect(third.status).toBe('done');
      expect(third.card.includedCount).toBe(3);
      expect(published.at(-1)?.result).toContain('3 of 3 shops');
      expect(published.at(-1)?.result).toContain('A: 30.00');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects yesterday business date in date column', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'branches-closed-date-'));
    try {
      const a = join(dir, 'a.csv'), b = join(dir, 'b.csv'), c = join(dir, 'c.csv');
      writeFileSync(a, 'code,cash,card,total,date\nA,10,5,15,2026-12-30\n');
      writeFileSync(b, 'code,cash,card,total,date\nA,5,5,10,2026-12-29\n');
      writeFileSync(c, 'code,cash,card,total,date\nA,3,2,5,2026-12-30\n');
      const visits: string[] = [];
      const published: { id: string; result: string }[] = [];
      const host = makeHost({ 'Shop A': a, 'Shop B': b, 'Shop C': c }, visits, published);

      const res = await closeThreeBranches('Close three shops', ['shops'], host, { date: '2026-12-30' });
      expect(res.status).toBe('failed');
      expect(res.card.includedCount).toBe(2);
      expect(published.at(-1)?.result).toContain('Shop B: Result file is from another day');
      expect(published.at(-1)?.result).toContain('A: 20.00');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
