import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conductorLockPath, dropConductorLock, markConductorTurns, takeConductorLock } from './conductor-lock.js';

const now = new Date('2026-12-23T02:00:00Z');
const ago = (min: number): string => new Date(now.getTime() - min * 60_000).toISOString();
const dirOf = (): string => mkdtempSync(join(tmpdir(), 'conductor-lock-'));
const runOf = (dir: string): string => (JSON.parse(readFileSync(conductorLockPath(dir), 'utf8')) as { run: string }).run;

/** The lock of `old` is taken over while another process does `steps` with it. */
async function during(steps: string) {
  const dir = dirOf();
  try {
    writeFileSync(conductorLockPath(dir), JSON.stringify({ run: 'old', at: ago(60) }));
    const at = join(dir, 'leaving'), child = join(dir, 'child.ts');
    writeFileSync(child, `import { writeFileSync } from 'node:fs';
      import { dropConductorLock, markConductorTurns, takeConductorLock } from ${JSON.stringify(join(import.meta.dir, 'conductor-lock.ts'))};
      const dir = ${JSON.stringify(dir)}, now = new Date(${now.getTime()});
      writeFileSync(${JSON.stringify(at)}, '');
      ${steps}`);
    let other: Bun.Subprocess<'ignore', 'pipe', 'inherit'> | undefined;
    // onTakeover stands between the look at the holder and the replacement
    const mine = takeConductorLock({ dir, runId: 'taker', now, staleMin: 30, onTakeover: () => {
      other = Bun.spawn([process.execPath, child], { stdout: 'pipe', stderr: 'inherit' });
      while (!existsSync(at)) Bun.sleepSync(5);
      Bun.sleepSync(400); // long enough for a process that is not held back
    } });
    const said = (await new Response(other!.stdout).text()).trim();
    expect(await other!.exited).toBe(0);
    return { mine: mine.ok, said, lock: JSON.parse(readFileSync(conductorLockPath(dir), 'utf8')) as object };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('the old holder leaves and another comes while its lock is taken over: one of the two holds it, not both', async () => {
  expect(await during("dropConductorLock(dir, 'old'); console.log(takeConductorLock({ dir, runId: 'other', now, staleMin: 30 }).ok);"))
    .toEqual({ mine: true, said: 'false', lock: { run: 'taker', at: now.toISOString() } });
}, 20_000);

test('the old holder marks its turns while its lock is taken over: the new holder keeps the lock', async () => {
  expect(await during("markConductorTurns(dir, 'old');")).toEqual({ mine: true, said: '', lock: { run: 'taker', at: now.toISOString() } });
  const dir = dirOf();
  try {
    takeConductorLock({ dir, runId: 'a', now, staleMin: 30 });
    markConductorTurns(dir, 'a');
    expect(JSON.parse(readFileSync(conductorLockPath(dir), 'utf8'))).toEqual({ run: 'a', at: now.toISOString(), turns: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 20_000);

test('a taker that died in the middle keeps nobody out, and only the holder drops the lock', async () => {
  const dir = dirOf();
  try {
    writeFileSync(conductorLockPath(dir), JSON.stringify({ run: 'old', at: ago(60) }));
    const child = join(dir, 'child.ts');
    writeFileSync(child, `import { takeConductorLock } from ${JSON.stringify(join(import.meta.dir, 'conductor-lock.ts'))};
      takeConductorLock({ dir: ${JSON.stringify(dir)}, runId: 'dies', now: new Date(${now.getTime()}), staleMin: 30, onTakeover: () => process.kill(process.pid, 'SIGKILL') });`);
    await Bun.spawn([process.execPath, child], { stdout: 'ignore', stderr: 'ignore' }).exited;
    expect(runOf(dir)).toBe('old');
    expect(takeConductorLock({ dir, runId: 'next', now, staleMin: 30 })).toEqual({ ok: true });
    expect(takeConductorLock({ dir, runId: 'late', now, staleMin: 30 })).toEqual({ ok: false, holder: 'next', ageMin: 0 });
    dropConductorLock(dir, 'old');
    expect(runOf(dir)).toBe('next');
    dropConductorLock(dir, 'next');
    expect(existsSync(conductorLockPath(dir))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 20_000);
