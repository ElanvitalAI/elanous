import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { concurrentPulse } from './OPEN-FINDINGS-CLOSED-GUARDIAN-PULSE-ONE-AT-A-TIME.js';

for (const seed of [1, 2]) test(`real guardian pulse road seed ${seed}`, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'guardian-open-findings-'));
  try {
    const { rows } = await runSimWorldPackInProcess({ world: 'guardian', only: 'OPEN-FINDINGS-CLOSED-GUARDIAN-PULSE-ONE-AT-A-TIME', runDir, seed, engine: 'legacy', packRoot: SIM_WORLD_PACK_ROOT, expectBaseFile: null, expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/guardian/OPEN-FINDINGS-CLOSED-GUARDIAN-PULSE-ONE-AT-A-TIME.json') });
    expect(rows.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 90000);

// Linux lets us inspect the detached children after the test runner has exited.
test.skipIf(process.platform !== 'linux')('the real scene leaves no guardian subcommands using its temporary cache', async () => {
  const home = mkdtempSync(join(tmpdir(), 'guardian-cache-cleanup-'));
  try {
    const marker = `GUARDIAN_CLEANUP_TEST=${home}`;
    const child = Bun.spawn([process.execPath, 'test', '--test-name-pattern', '^real guardian pulse road seed 1$', import.meta.path], {
      env: { ...process.env, HOME: home, XDG_CACHE_HOME: join(home, '.cache'), GUARDIAN_CLEANUP_TEST: home },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ code, output: `${stdout}\n${stderr}`.includes('1 pass') }).toEqual({ code: 0, output: true });
    const survivors: string[] = [];
    for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
      try {
        const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
        if (!env.includes(marker)) continue;
        const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
        if (command.includes("'guardian' 'sub'") || command.includes('guardian\0sub\0')) survivors.push(pid);
      } catch (error) {
        if (!['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
    }
    expect(survivors).toEqual([]);
    rmSync(home, { recursive: true, force: true });
    expect(() => readFileSync(join(home, '.cache'))).toThrow();
  } finally { rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}, 120000);

test('guardian pulse can run again after its holder exits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-restart-'));
  try {
    await concurrentPulse(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
