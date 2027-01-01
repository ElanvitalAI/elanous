import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-62535-PROOF',
  title: 'Installation tests cannot skip missing runtime preparation',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'install-contract');
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    const log = join(root, 'uv.log');
    writeFileSync(join(bin, 'uv'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$FAKE_UV_LOG"\nif [ "$FAIL_STAGE" = "$1" ]; then exit 9; fi\nexit 0\n', { mode: 0o755 });
    const repo = resolve(import.meta.dir, '../../../..');
    const files = ['test/architecture-deliverables.contract.test.ts', 'test/plugin-ratchet/architecture-deliverables/contract.test.ts'];
    const issues: string[] = [];
    const check = (name: string, ok: boolean, details: string) => { if (!ok) issues.push(`${name}: ${details}`); };
    for (const file of files) {
      for (const stage of ['success', 'sync', 'run'] as const) {
        writeFileSync(log, '');
        const run = Bun.spawnSync([process.execPath, 'test', file, '-t', '^plugin installs$'], {
          cwd: repo, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, FAKE_UV_LOG: log, FAIL_STAGE: stage },
          stdout: 'pipe', stderr: 'pipe', timeout: 60_000,
        });
        const output = run.stdout.toString() + run.stderr.toString();
        const commands = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
        const expected = stage === 'sync'
          ? ['sync --extra python-engines']
          : ['sync --extra python-engines', 'run --extra python-engines python -m playwright install chromium'];
        check(`U1-${file}-${stage}-commands`, JSON.stringify(commands) === JSON.stringify(expected), JSON.stringify(commands));
        if (stage === 'success') {
          check(`C1-${file}-success`, run.exitCode === 0 && /1 pass/.test(output) && !/1 skip/.test(output), output);
        } else {
          check(`C1-${file}-${stage}-failure`, run.exitCode !== 0 && /1 fail/.test(output) && output.includes('runtime preparation failed'), output);
        }
      }
      const other = Bun.spawnSync([process.execPath, 'test', file, '-t', '^plugin declares the four-stage output contract$'], { cwd: repo, stdout: 'pipe', stderr: 'pipe', timeout: 60_000 });
      const output = other.stdout.toString() + other.stderr.toString();
      check(`E1-${file}-declaration`, other.exitCode === 0 && /1 pass/.test(output), output);
    }
    ctx.recorder.event('install-contract', { issues: issues.length });
    return issues.length ? { ok: false, reason: issues.join('\n'), diff: issues.join('\n') } : { ok: true };
  },
}];
