import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const id = 'GOAL-FU-MAIN-E972BDCFE36586924D25-PROOF';
const focusedTest = 'src/ux-sim/sim-world/supervisors/rtcu-voice-wake-word.sim.test.ts';
const addressee = 'src/voice/addressee.ts';
const wakeScene = 'src/ux-sim/sim-world/supervisors/rtcu-voice-wake-word.ts';
const wakeTest = focusedTest;
const repair = `      sinks.notify(askAddressee);\n      transition('listening');`;

function runFocused(cwd: string, file: string): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, ['test', file], {
    cwd, encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024,
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

function makeMutatedTree(dir: string, source: string): void {
  const copied = new Set([addressee, wakeScene, wakeTest]);
  const walk = (part: string) => {
    const from = join(root, part);
    const to = join(dir, part);
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const path = join(part, entry.name);
      if (copied.has(path)) {
        mkdirSync(join(dir, path, '..'), { recursive: true });
        writeFileSync(join(dir, path), path === addressee ? source.replace(repair, `      transition('listening');`) : readFileSync(join(root, path)));
      } else if (entry.isDirectory() && [...copied].some(file => file.startsWith(`${path}/`))) {
        walk(path);
      } else {
        symlinkSync(join(root, path), join(dir, path), entry.isDirectory() ? 'dir' : 'file');
      }
    }
  };
  walk('src');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The recorded main check stays green and removing its wake clarification turns it red',
  async run(ctx) {
    if (ctx.seed !== 1) return simWorldFailure('This proof is pinned to seed 1', 'seed');
    const current = runFocused(root, focusedTest);
    if (current.status !== 0 || !/\b3 pass\b/.test(current.output) || !/\b0 fail\b/.test(current.output)) {
      return simWorldFailure(`focused main check failed: ${current.output.slice(-4000)}`, 'current-check');
    }

    const source = readFileSync(join(root, addressee), 'utf8');
    if (source.split(repair).length !== 2) return simWorldFailure('wake clarification repair is not uniquely present', 'repair-signature');
    const negativeRoot = join(ctx.universeRoot, 'without-repair');
    makeMutatedTree(negativeRoot, source);
    const negative = runFocused(root, join(negativeRoot, wakeTest));
    if (negative.status === 0 || !/\b0 pass\b/.test(negative.output) || !/\b3 fail\b/.test(negative.output)) {
      return simWorldFailure(`removing the repair did not reproduce the red check: ${negative.output.slice(-4000)}`, 'negative-control');
    }

    ctx.recorder.event('fu-main-e972-proof', {
      current: '3 pass / 0 fail',
      withoutRepair: '0 pass / 3 fail',
      focusedTest,
    });
    return { ok: true };
  },
}];
