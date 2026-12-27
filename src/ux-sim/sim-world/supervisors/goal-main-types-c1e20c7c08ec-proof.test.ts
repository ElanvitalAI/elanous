import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';

const repo = resolve(import.meta.dir, '../../../..');
const proof = 'supervisors/GOAL-MAIN-TYPES-C1E20C7C08EC-PROOF';
const wake = 'src/kit/smart-merge/repair-lane.ts';
const busy = 'src/ux-sim/sim-world/supervisors/BUSY-HEADQUARTERS-STILL-BUYS-MISSING-SPOTS.ts';
const wakeFix = 'export interface RepairWakeEntry { pr: number; head: string; at: string; freshness?: true; requested?: true }';
const wakeOld = 'interface RepairWakeEntry { pr: number; head: string; at: string; freshness?: true; requested?: true }';
const busyFix = "const denied = [...w.events()].reverse().find(e => e.kind === 'offer-skip' && /stage daily budget/i.test(String(e.why)));";
const busyOld = "const denied = w.events().findLast(e => e.kind === 'offer-skip' && /stage daily budget/i.test(String(e.why)));";

test('SimKit green, original three diagnostics red, then green after restore', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-types-c1e20c7c08ec-'));
  try {
    for (const entry of readdirSync(repo)) {
      if (['.git', 'node_modules', '.elanous-test'].includes(entry)) continue;
      cpSync(join(repo, entry), join(root, entry), {
        recursive: true,
        filter: source => !['.git', 'node_modules', '.elanous-test'].includes(basename(source)),
      });
    }
    symlinkSync(realpathSync(join(repo, 'node_modules')), join(root, 'node_modules'), 'dir');
    const run = async () => {
      const result = await simCli(['sim', 'run', proof, '--cell', 'MAIN-TYPES-C1E20C7C08EC', '--seeds', '1'], { mode: 'spawn', allowPaths: [['sim', 'run']], cwd: root, entrypoint: join(root, 'bin/elanous.mjs'), timeoutMs: 180_000 });
      return { status: result.exitCode, output: result.stdout + result.stderr };
    };
    const green = await run();
    expect([green.status, green.output.includes('pass 1/1')]).toEqual([0, true]);
    const wakePath = join(root, wake), busyPath = join(root, busy);
    const originalWake = readFileSync(wakePath, 'utf8'), originalBusy = readFileSync(busyPath, 'utf8');
    expect(originalWake.split(wakeFix)).toHaveLength(2);
    expect(originalBusy.split(busyFix)).toHaveLength(2);
    writeFileSync(wakePath, originalWake.replace(wakeFix, wakeOld));
    writeFileSync(busyPath, originalBusy.replace(busyFix, busyOld));
    const red = await run();
    writeFileSync(wakePath, originalWake);
    writeFileSync(busyPath, originalBusy);
    const restored = await run();
    expect([red.status, red.output.includes('TS4058'), red.output.includes('TS2550'), red.output.includes('TS7006'), restored.status, restored.output.includes('pass 1/1')]).toEqual([1, true, true, true, 0, true]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 600_000);
