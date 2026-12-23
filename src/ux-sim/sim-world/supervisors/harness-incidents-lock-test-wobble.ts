import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const fixture = 'src/harness/harness-incidents-writer.fixture.ts';
const exit = { runId: 'sim-run', reason: 'signal', status: 143, signal: 'SIGTERM', at: '2026-10-02T13:49:07.000Z' };

async function trial(root: string): Promise<string | null> {
  mkdirSync(root, { recursive: true });
  // A separate connection owns the lock before the fixture's first BEGIN.
  const lock = new Database(join(root, '.incident-write-lock.sqlite'));
  lock.exec('BEGIN IMMEDIATE');
  const owner = Bun.spawn(['bun', fixture, root, JSON.stringify(exit), 'hold'], { stdout: 'pipe', stderr: 'pipe' });
  const ownerError = new Response(owner.stderr).text();
  let contenderError = Promise.resolve('(not started)');
  try {
    await Bun.sleep(100);
    if (owner.exitCode !== null) throw new Error('owner did not wait for initial lock');
    lock.exec('COMMIT');
    const reader = owner.stdout.getReader();
    const ready = await reader.read();
    reader.releaseLock();
    if (!new TextDecoder().decode(ready.value).includes('locked')) throw new Error('owner did not acquire lock');
    const contender = Bun.spawn(['bun', fixture, root, JSON.stringify(exit)], { stdout: 'pipe', stderr: 'pipe' });
    contenderError = new Response(contender.stderr).text();
    try {
      await Bun.sleep(100);
      if (contender.exitCode !== null) throw new Error('contender did not wait');
      writeFileSync(join(root, 'release-hold'), '');
      const codes = await Promise.all([owner.exited, contender.exited]);
      if (codes[0] !== 0 || codes[1] !== 0) throw new Error(`exit codes ${codes}`);
      const lines = readFileSync(join(root, 'incidents', '2026-10-02.jsonl'), 'utf8').trim().split('\n');
      if (lines.length !== 1 || JSON.parse(lines[0]!).runId !== 'sim-run') throw new Error(`unexpected rows ${lines}`);
      return null;
    } finally {
      if (contender.exitCode === null) contender.kill();
      await contender.exited;
    }
  } catch (error) {
    if (owner.exitCode === null) owner.kill();
    await owner.exited;
    return `${error}\nowner stderr: ${await ownerError}\ncontender stderr: ${await contenderError}`;
  } finally {
    if (owner.exitCode === null) owner.kill();
    await owner.exited;
    lock.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HARNESS-INCIDENTS-LOCK-TEST-WOBBLE',
  title: 'Incident writer waits for the initial lock',
  async run(ctx) {
    const failures: string[] = [];
    // Ten independent worlds run in parallel, repeated ten times under process load.
    for (let batch = 0; batch < 10; batch++) {
      const results = await Promise.all(Array.from({ length: 10 }, (_, i) => trial(join(ctx.universeRoot, `trial-${batch}-${i}`))));
      failures.push(...results.filter((result): result is string => result !== null));
    }
    ctx.recorder.event('incident-lock-trials', { trials: 100, failures: failures.length, firstFailure: failures[0] ?? null });
    return failures.length === 0 ? { ok: true } : { ok: false, diff: `${failures.length} failures: ${failures[0]}` };
  },
}];
