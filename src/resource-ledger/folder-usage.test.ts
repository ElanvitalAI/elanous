import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { folderUsage, folderUsageGib } from './body-usage.js';

const HELD_MB = 200;

test.if(process.platform === 'linux')('the memory of a command counts for the folder it runs in, and for no other', async () => {
  const mine = realpathSync(mkdtempSync(join(tmpdir(), 'folder-usage-')));
  const child = spawn(process.execPath, ['-e', `const b = Buffer.alloc(${HELD_MB} * 1024 * 1024, 1); console.log(b.length); setInterval(() => b[0], 1000)`], { cwd: mine, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise<void>(done => child.stdout!.once('data', () => done()));
    expect(folderUsageGib(mine)! * 1024).toBeGreaterThanOrEqual(HELD_MB);
    expect(folderUsageGib(`${mine}-other`)).toBe(0);
  } finally { child.kill('SIGKILL'); rmSync(mine, { recursive: true, force: true }); }
});

test('a process of the folder that cannot be read makes the size unknown, one that works elsewhere does not', () => {
  const root = mkdtempSync(join(tmpdir(), 'folder-proc-')), mine = join(root, 'mine');
  const add = (pid: string, cwd: string, rollup?: string) => { mkdirSync(join(root, 'proc', pid), { recursive: true }); symlinkSync(cwd, join(root, 'proc', pid, 'cwd')); if (rollup !== undefined) writeFileSync(join(root, 'proc', pid, 'smaps_rollup'), rollup); };
  const read = () => folderUsageGib(mine, join(root, 'proc'));
  try {
    add('1', mine, `Rss:  9 kB\nPss:  ${1024 ** 2} kB\n`);
    add('2', join(root, 'other'), 'no numbers');
    expect(read()).toBe(1);
    writeFileSync(join(root, 'proc', '1', 'cmdline'), 'node\0/repo/node_modules/.bin/tsc\0-p');
    expect(folderUsage(mine, join(root, 'proc'))).toEqual({ gib: 1, checkGib: 1 });
    add('3', join(mine, 'src')); // still there, and its memory file is not
    expect(read()).toBeNull();
    rmSync(join(root, 'proc', '3'), { recursive: true });
    expect(read()).toBe(1);
    add('4', join(mine, 'src'), 'Rss:  9 kB\n');
    expect(read()).toBeNull();
    rmSync(join(root, 'proc', '4', 'smaps_rollup')); mkdirSync(join(root, 'proc', '4', 'smaps_rollup'));
    expect(read()).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
