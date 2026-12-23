import { describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { landedRedTick, type LandedRedPolicy, type LandedRedPorts, type Landing } from './landed-red.js';

const POLICY: LandedRedPolicy = { windowH: 12, candidatesMax: 5, repairWaitMin: 20, revertMax: 2, revertOf: 20 };

describe('landedRedTick', () => {
  it('treats a torn book as an empty book', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'landed-red-test-'));
    const book = join(dir, 'book.json');
    writeFileSync(book, '{torn json!!!');
    const landing: Landing = { pr: 1, head: 'a', merged: 'a', parent: 'b', at: 1000, files: ['src/x.ts'] };
    let checked = 0;
    const ports: LandedRedPorts = {
      now: () => 2000,
      book,
      landings: () => [landing],
      reds: () => [{ test: 't1' }],
      check: () => { checked++; return { state: 'done', host: 'h1', failures: ['t1'] }; },
      repair: () => 'R-1',
      repairGreen: () => false,
      revert: () => ({ ok: true, pr: 2 }),
      tell: () => {},
      stopShare: () => {},
    };
    await landedRedTick(ports, POLICY);
    expect(checked).toBe(1);
  });

  it('continues other landings when a port throws for one landing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'landed-red-test-'));
    const book = join(dir, 'book.json');
    const l1: Landing = { pr: 1, head: 'a1', merged: 'a1', parent: 'b1', at: 1000, files: ['src/x.ts'] };
    const l2: Landing = { pr: 2, head: 'a2', merged: 'a2', parent: 'b2', at: 1000, files: ['src/y.ts'] };
    const checked: number[] = [];
    const ports: LandedRedPorts = {
      now: () => 2000,
      book,
      landings: () => [l1, l2],
      reds: () => [{ test: 't1' }],
      check: l => {
        if (l.pr === 1) throw new Error('boom');
        checked.push(l.pr);
        return { state: 'done', host: 'h1', failures: ['t1'] };
      },
      repair: () => 'R-2',
      repairGreen: () => false,
      revert: () => ({ ok: true, pr: 3 }),
      tell: () => {},
      stopShare: () => {},
    };
    await landedRedTick(ports, POLICY);
    expect(checked).toEqual([2]);
  });

  it('retries resumeShare on the next tick when resumeShare throws', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'landed-red-test-'));
    const book = join(dir, 'book.json');
    const reverted: Landing[] = [1, 2, 3].map(pr => ({ pr, head: `h${pr}`, merged: `m${pr}`, parent: `p${pr}`, at: 1000, files: ['src/x.ts'] }));
    writeFileSync(book, JSON.stringify({
      cases: Object.fromEntries(reverted.map(l => [String(l.pr), { pr: l.pr, at: l.at, tests: {}, reverted: true, closed: true }])),
    }));
    let inWindow = true, failResume = true, resumedTo = 0;
    const ports: LandedRedPorts = {
      now: () => 2000,
      book,
      landings: () => (inWindow ? reverted : []),
      reds: () => [],
      check: () => ({ state: 'unmeasured' }),
      repair: () => 'R-1',
      repairGreen: () => true,
      revert: () => ({ ok: true, pr: 99 }),
      tell: () => {},
      stopShare: () => 25,
      resumeShare: prev => { if (failResume) throw new Error('transient'); resumedTo = prev; return true; },
    };
    await landedRedTick(ports, POLICY);
    inWindow = false;
    await expect(landedRedTick(ports, POLICY)).rejects.toThrow('transient');
    expect(resumedTo).toBe(0);
    failResume = false;
    await landedRedTick(ports, POLICY);
    expect(resumedTo).toBe(25);
  });
});
