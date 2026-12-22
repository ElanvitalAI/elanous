import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { TSC_HEAP_MB } from '../../../typecheck-ratchet.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CHILD-TSC-SLOT',
  title: 'Harness child typechecks share the host slot ledger and fleet memory budget',
  async run(ctx) {
    const cwd = join(ctx.universeRoot, 'checkout');
    const bin = join(ctx.universeRoot, 'bin');
    const slotDir = join(ctx.universeRoot, 'slots');
    for (const dir of [cwd, bin, slotDir]) mkdirSync(dir, { recursive: true });
    const ledger = join(slotDir, 'ledger.json');
    const captured = join(ctx.universeRoot, 'compiler.json');
    const policy = join(ctx.universeRoot, 'tsc-radius.yaml');
    for (const name of ['tsc-radius.yaml', 'tsc-radius-compiler.yaml', 'tsc-radius-dts.yaml', 'tsc-radius-slots.yaml']) {
      const source = readFileSync(join(repo, 'graphs/policies', name), 'utf8');
      writeFileSync(join(ctx.universeRoot, name), name === 'tsc-radius-slots.yaml'
        ? source.replace(/^mem_reserve_gb:.*$/m, 'mem_reserve_gb: 0.001')
          .replace(/^poll_sec:.*$/m, 'poll_sec: 0.01').replace(/^wait_sec:.*$/m, 'wait_sec: 0.001')
        : source);
    }
    const init = spawnSync('git', ['init', '-q'], { cwd, encoding: 'utf8' });
    if (init.status !== 0) return { ok: false, diff: 'Could not initialize the synthetic checkout' };
    writeFileSync(join(cwd, 'tsconfig.json'), '{}');
    writeFileSync(join(cwd, 'change.ts'), 'export const answer = 42;\n');
    // The actual CLI launches this fake compiler. Capture the ledger before the process exits.
    writeFileSync(join(bin, 'bunx'), `#!/bin/sh
exec "${process.execPath}" -e '
const fs = require("node:fs");
const { FIXTURE_LEDGER, FIXTURE_CAPTURE, FIXTURE_SIGNAL, NODE_OPTIONS } = process.env;
fs.writeFileSync(FIXTURE_CAPTURE, JSON.stringify({
  nodeOptions: NODE_OPTIONS,
  argv: process.argv.slice(1, 3),
  slots: JSON.parse(fs.readFileSync(FIXTURE_LEDGER, "utf8")),
}));
if (FIXTURE_SIGNAL === "1") process.kill(process.pid, "SIGKILL");
' -- "$@"
`, { mode: 0o755 });
    const invoke = (signal = false) => {
      rmSync(captured, { force: true });
      return spawnElanousSync(['--test', '--config-dir', ctx.universeRoot, 'self', 'typecheck'], {
        cwd, stateDir: ctx.universeRoot, encoding: 'utf8', timeout: 30_000,
        env: {
          ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, NODE_OPTIONS: '--enable-source-maps --max-old-space-size=4096',
          ELANOUS_TSC_RADIUS_POLICY: policy, ELANOUS_TSC_SLOT_DIR: slotDir, ELANOUS_TSC_SLOTS: '1',
          FIXTURE_LEDGER: ledger, FIXTURE_CAPTURE: captured, FIXTURE_SIGNAL: signal ? '1' : '0',
        },
      });
    };
    const checkLaunch = (status: number, signal = false) => {
      const run = invoke(signal);
      const capture = existsSync(captured) ? JSON.parse(readFileSync(captured, 'utf8')) : null;
      const released = existsSync(ledger) && readFileSync(ledger, 'utf8').trim() === '[]';
      ctx.recorder.event('child-typecheck', { status: run.status, capture, released });
      return run.status === status && released
        && capture?.nodeOptions === `--enable-source-maps --max-old-space-size=${TSC_HEAP_MB}`
        && JSON.stringify(capture?.argv) === '["tsc","--noEmit"]'
        && capture?.slots.length === 1 && capture.slots[0].kind === 'affected'
        && capture.slots[0].owner === 'child-harness' && capture.slots[0].gb === 0.87890625
        && (!signal || `${run.stdout}${run.stderr}`.includes('SIGKILL'));
    };
    if (!checkLaunch(0)) return { ok: false, diff: `Compiler did not hold and release a 900 MiB slot with the ${TSC_HEAP_MB} MiB heap ceiling` };
    if (!checkLaunch(1, true)) return { ok: false, diff: 'Signaled compiler did not fail closed and release its slot' };

    const checkRefusal = (reason: string) => {
      const before = readFileSync(ledger, 'utf8');
      const run = invoke();
      const line = `${run.stdout}${run.stderr}`.split('\n').find((entry) => entry.includes('TSC slot refused:'));
      const unchanged = readFileSync(ledger, 'utf8') === before;
      ctx.recorder.event('slot-refusal', { line, unchanged, spawned: existsSync(captured) });
      return run.status === 1 && line?.includes(reason) && unchanged && !existsSync(captured);
    };
    writeFileSync(ledger, JSON.stringify([{ id: 'occupied', pid: process.pid, kind: 'land-full', gb: 1000000, owner: 'other', startedAt: Date.now() }]));
    if (!checkRefusal('ledger full')) return { ok: false, diff: 'Saturated ledger changed or allowed a compiler launch' };
    writeFileSync(ledger, '');
    if (!checkRefusal('ledger-error')) return { ok: false, diff: 'Empty ledger file was accepted or changed' };
    writeFileSync(ledger, JSON.stringify([{ pid: process.pid, kind: 'land-full', gb: 1, owner: 'other', startedAt: Date.now() }]));
    if (!checkRefusal('invalid slot ledger')) return { ok: false, diff: 'Ledger entry without an id was accepted or changed' };
    // A directory at the ledger path fails on both privileged and unprivileged runners.
    rmSync(ledger);
    mkdirSync(ledger);
    const unavailable = invoke();
    const output = `${unavailable.stdout}${unavailable.stderr}`;
    const unchanged = statSync(ledger).isDirectory();
    const spawned = existsSync(captured);
    ctx.recorder.event('slot-refusal', { status: unavailable.status, unchanged, spawned });
    if (unavailable.status !== 1 || !output.includes('TSC slot refused: ledger-error:') || !unchanged || spawned) {
      return { ok: false, diff: 'Unavailable ledger was accepted or changed' };
    }
    return { ok: true };
  },
}];
