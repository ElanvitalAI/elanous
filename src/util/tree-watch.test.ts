import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { watchTree } from './tree-watch.js';

const until = async (what: string, done: () => boolean): Promise<void> => {
  for (let i = 0; i < 1_000 && !done(); i++) await Bun.sleep(10);
  if (!done()) throw new Error(`timed out waiting for ${what}`);
};

test('Linux: the program goes on while a large tree is taken in, and deep changes are told after it', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tree-watch-')));
  const told: Array<string | null> = [];
  try {
    const FOLDERS = 400;
    for (let i = 0; i < FOLDERS; i++) mkdirSync(join(root, `a${i % 20}`, `b${i}`), { recursive: true });
    mkdirSync(join(root, 'nested', '.git'), { recursive: true }); mkdirSync(join(root, 'nested', 'src'));
    let turns = 0;
    let done = false;
    const count = () => { turns++; if (!done) setImmediate(count); };
    const watcher = watchTree(root, (_event, file) => { told.push(file); }, 'linux');
    setImmediate(count);
    await watcher.ready; done = true;
    expect(turns).toBeGreaterThan(FOLDERS);                          // one turn of the program for each folder at least

    writeFileSync(join(root, 'a7', 'b7', 'deep.txt'), '1');
    await until('a deep file', () => told.includes('a7/b7/deep.txt'));
    mkdirSync(join(root, 'moved', 'below'), { recursive: true });     // made after the walk
    await until('the new folder', () => told.includes('moved/below'));
    writeFileSync(join(root, 'moved', 'below', 'new.txt'), '1');
    await until('a file in the new folder', () => told.includes('moved/below/new.txt'));
    renameSync(join(root, 'moved'), join(root, 'again'));
    await Bun.sleep(200);
    writeFileSync(join(root, 'again', 'below', 'new.txt'), '2');
    await until('a file under the new name', () => told.includes('again/below/new.txt'));

    writeFileSync(join(root, 'nested', 'src', 'theirs.txt'), '1');
    await Bun.sleep(200);
    expect(told.some(file => file?.startsWith('nested/src'))).toBe(false);
    watcher.close(); told.length = 0;
    writeFileSync(join(root, 'a7', 'b7', 'deep.txt'), '2');
    await Bun.sleep(200);
    expect(told).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a folder that is not there is the caller’s error, as with fs.watch', () => {
  expect(() => watchTree('/nowhere/at/all', () => {}, 'linux')).toThrow();
});
