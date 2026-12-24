import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reclaimBlind } from '../kit/reap/worktree-reclaim.js';
import { spawnTick, withSystemDirs } from './tick-process.js';

test('a worker started by a tick runs on its own: spawnTick returns while that worker is still at work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tick-own-worker-'));
  const file = (name: string) => join(root, name);
  const until = async (name: string) => {
    const end = Date.now() + 10_000;
    while (!existsSync(file(name))) { if (Date.now() > end) throw new Error(`${name} never appeared`); await Bun.sleep(20); }
  };
  try {
    mkdirSync(file('bin')); mkdirSync(file('state'), { mode: 0o700 });
    writeFileSync(file('bin/elanous.mjs'), `import { existsSync, writeFileSync } from 'node:fs';
const root = ${JSON.stringify(root)};
writeFileSync(root + '/began', process.argv.slice(2).join(' '));
const end = Date.now() + 30_000;
while (!existsSync(root + '/go') && Date.now() < end) await new Promise(done => setTimeout(done, 20));
writeFileSync(root + '/finished', '');
`);
    const child = await spawnTick(root, file('state'), ['product-storyboards']); // waiting for the worker here would never return: «go» is written below
    await until('began');
    expect(existsSync(file('finished'))).toBe(false);
    expect(await Bun.file(file('began')).text()).toContain('loop trigger product-storyboards');
    expect(child.pid).toBeGreaterThan(1);
    writeFileSync(file('go'), '');
    await until('finished');
  } finally { writeFileSync(file('go'), ''); rmSync(root, { recursive: true, force: true }); }
}, 20_000);

test('a cron PATH gains the system dirs once and keeps its order', () => {
  expect(withSystemDirs('/a/bin:/usr/bin:/bin')).toBe('/a/bin:/usr/bin:/bin:/usr/sbin:/sbin');
  expect(withSystemDirs('/usr/sbin:/usr/bin')).toBe('/usr/sbin:/usr/bin:/sbin');
  expect(withSystemDirs(undefined)).toBe('/usr/sbin:/sbin');
});
test('a run that could not read one process cwd is blind; a run that kept every tree for a reason is not', () => {
  expect(reclaimBlind({ removed: [], kept: { 'process cwd unknown': 276, 'seat root': 4 } })).toBe(true);
  expect(reclaimBlind({ removed: [], kept: { 'younger than 6h': 9 } })).toBe(false);
  expect(reclaimBlind({ removed: ['/x'], kept: { 'process cwd unknown': 1 } })).toBe(false);
});
