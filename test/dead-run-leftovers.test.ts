import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processAlive, removeDeadRunLeftovers } from './dead-run-leftovers.js';

test('what a killed run left is removed by the next run, and nothing else', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dead-run-'));
  try {
    // A process that has ended: its id is free again and nobody lives under it for the length of this test.
    const dead = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' }).pid;
    expect(processAlive(dead)).toBe(false);
    expect(processAlive(process.pid)).toBe(true);
    writeFileSync(join(dir, `eln-test-gh-${dead}.sock`), '');
    mkdirSync(join(dir, `elanous-test-gh-${dead}`));
    writeFileSync(join(dir, `elanous-test-gh-${dead}`, 'calls.log'), 'x');
    writeFileSync(join(dir, `eln-test-gh-${process.pid}.sock`), '');   // this run's own
    writeFileSync(join(dir, `eln-test-gh-${process.ppid}.sock`), '');  // a run that is still alive
    writeFileSync(join(dir, 'eln-test-gh-notes.sock'), '');            // no process id: not ours to judge
    writeFileSync(join(dir, `somebody-else-${dead}.sock`), '');        // another name
    expect(removeDeadRunLeftovers(dir, /^eln-test-gh-(\d+)\.sock$/u)).toEqual([`eln-test-gh-${dead}.sock`]);
    expect(removeDeadRunLeftovers(dir, /^elanous-test-gh-(\d+)$/u)).toEqual([`elanous-test-gh-${dead}`]);
    for (const kept of [`eln-test-gh-${process.pid}.sock`, `eln-test-gh-${process.ppid}.sock`, 'eln-test-gh-notes.sock', `somebody-else-${dead}.sock`]) expect(existsSync(join(dir, kept))).toBe(true);
    expect(existsSync(join(dir, `elanous-test-gh-${dead}`))).toBe(false);
    // a young entry of a process not seen here is left alone when the caller asks for an age
    writeFileSync(join(dir, `eln-test-gh-${dead}.sock`), '');
    expect(removeDeadRunLeftovers(dir, /^eln-test-gh-(\d+)\.sock$/u, { olderThanMs: 3_600_000 })).toEqual([]);
    expect(removeDeadRunLeftovers(dir, /^eln-test-gh-(\d+)\.sock$/u, { olderThanMs: 3_600_000, now: Date.now() + 2 * 3_600_000 })).toEqual([`eln-test-gh-${dead}.sock`]);
    expect(removeDeadRunLeftovers(join(dir, 'absent'), /^x-(\d+)$/u)).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
