import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describeStall, namesTheJob } from './loop-stall.js';

const frame = (name: string, sourceURL = '/Users/someone/app/src/nexus/a.ts', line = 7) => ({ name, sourceURL, line });

test('a stall names what ran most and the job that started it, by function and source line only', () => {
  const stall = describeStall(2_000, [
    { frames: [{ name: 'parse' }, frame('readRows'), frame('tick', '/Users/someone/app/src/nexus/b.ts', 3)] },
    { frames: [frame('readRows'), frame('tick', '/Users/someone/app/src/nexus/b.ts', 3)] },
    { frames: [frame('sortRows'), frame('tick', '/Users/someone/app/src/nexus/b.ts', 3)] },
  ]);
  expect(stall).toEqual({ ms: 2_000, samples: 3, running: ['readRows nexus/a.ts:7 67%', 'sortRows nexus/a.ts:7 33%'], job: ['tick nexus/b.ts:3 100%'] });
  expect(JSON.stringify(stall)).not.toContain('someone');
});

test('a short delay and a machine that slept are not stalls; a name that is not a function name is not copied', () => {
  expect(describeStall(999, [{ frames: [frame('x')] }])).toBeNull();
  expect(describeStall(3_600_000, [])).toBeNull();
  expect(describeStall(1_500, [])).toEqual({ ms: 1_500, samples: 0, running: [], job: [] });
  expect(describeStall(1_500, [{ frames: [frame('token=abc;"hello"')] }])!.running).toEqual(['(anonymous) nexus/a.ts:7 100%']);
});

test('only a -dev install names the job', () => {
  expect(namesTheJob('0.4.25-dev.0', 'darwin')).toBe(true);
  expect(namesTheJob('0.4.25', 'linux')).toBe(false);
  expect(namesTheJob('0.4.26-rc.1', 'linux')).toBe(false);
  expect(namesTheJob('0.4.25-dev.0', 'win32')).toBe(false);
});

// The shipped path in its own process: the real profiler, a real blocked loop.
function blockedProcess(version: string): { short: number; seen: { ms: number; samples: number; running: string[]; job: string[] }[] } {
  const script = `
    const { startLoopStallReporter } = await import(${JSON.stringify(join(import.meta.dir, 'loop-stall.ts'))});
    const seen = []; startLoopStallReporter((s) => seen.push(s), ${JSON.stringify(version)});
    function blockTheLoop(ms) { const end = performance.now() + ms; let n = 0; while (performance.now() < end) n += JSON.stringify([n]).length; return n; }
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(600); blockTheLoop(400); await wait(600); const short = seen.length;
    blockTheLoop(1500); await wait(600);
    console.log('RESULT' + JSON.stringify({ short, seen })); process.exit(0);`;
  const run = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 30_000 });
  const line = run.stdout.split('\n').find((l) => l.startsWith('RESULT'));
  expect(line, run.stderr).toBeDefined();
  return JSON.parse(line!.slice(6));
}

test.skipIf(process.platform === 'win32')('a loop blocked for 1.5 s gives one line with the function that blocked it; 0.4 s gives none', () => {
  const { short, seen } = blockedProcess('0.4.25-dev.0');
  expect(short).toBe(0);
  expect(seen.length).toBe(1);
  expect(seen[0]!.ms).toBeGreaterThan(1_000);
  expect(seen[0]!.running[0]).toContain('blockTheLoop');
}, 40_000);

test('a published version gives the same line with the time only', () => {
  const { short, seen } = blockedProcess('0.4.25');
  expect(short).toBe(0);
  expect(seen.length).toBe(1);
  expect(seen[0]!.ms).toBeGreaterThan(1_000);
  expect(seen[0]).toMatchObject({ samples: 0, running: [], job: [] });
}, 40_000);
