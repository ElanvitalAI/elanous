import { test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'bun:test';

let launched: string[] = [];
mock.module('../../instance/spawn-elanous.js', () => ({
  spawnElanous(args: string[]) {
    launched = args;
    const child = Object.assign(new EventEmitter(), { pid: 12345, unref() {} });
    queueMicrotask(() => child.emit('spawn'));
    return child;
  },
}));
const { localHarnessDoor } = await import('./local-harness.js');
// The imported door has captured the test double; release Bun's process-wide module override before other files load.
mock.restore();

test('local harness sends its selected brain to the fleet batch entry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-brain-'));
  const result = await localHarnessDoor(process.cwd(), dir, 'DSP', null, () => true).start({ cell: 'LAND-REPAIR-1', pr: 1, version: '0.4.27', brief: 'repair', brain: 'codex', branch: 'repair', head: 'a'.repeat(40) });
  const goalsPath = launched[launched.indexOf('--goals-file') + 1];
  const brain = goalsPath ? JSON.parse(readFileSync(goalsPath, 'utf8'))[0].brain ?? null : null;
  const option = launched.indexOf('--brain');
  const observed = option >= 0 ? launched[option + 1] : brain;
  if (observed !== 'codex') throw new Error(`selected brain: expected codex, observed ${JSON.stringify(observed)} (start: ${JSON.stringify(result)})`);
});

test('local harness leaves an unspecified brain unspecified', async () => {
  launched = [];
  const dir = mkdtempSync(join(tmpdir(), 'harness-default-'));
  const result = await localHarnessDoor(process.cwd(), dir, 'DSP', null, () => true).start({ cell: 'LAND-REPAIR-2', pr: 2, version: '0.4.27', brief: 'repair', branch: 'repair', head: 'a'.repeat(40) });
  const path = launched[launched.indexOf('--goals-file') + 1];
  const brain = path ? JSON.parse(readFileSync(path, 'utf8'))[0].brain ?? null : 'no launch';
  if (brain !== null || launched.includes('--brain')) throw new Error(`default brain: expected unset, observed ${JSON.stringify(brain)} (start: ${JSON.stringify(result)})`);
});

test('local harness starts two doors concurrently after releasing the module mock', async () => {
  const first = localHarnessDoor(process.cwd(), mkdtempSync(join(tmpdir(), 'harness-concurrent-a-')), 'DSP', null, () => true);
  const second = localHarnessDoor(process.cwd(), mkdtempSync(join(tmpdir(), 'harness-concurrent-b-')), 'DSP', null, () => true);
  const [a, b] = await Promise.all([
    first.start({ cell: 'LAND-REPAIR-A', pr: 1, version: '0.4.27', brief: 'repair', branch: 'repair', head: 'a'.repeat(40) }),
    second.start({ cell: 'LAND-REPAIR-B', pr: 2, version: '0.4.27', brief: 'repair', branch: 'repair', head: 'b'.repeat(40) }),
  ]);
  if (!('run' in a) || !('run' in b)) throw new Error(`concurrent starts: expected two runs, observed ${JSON.stringify({ a, b })}`);
});
