// The subject is a test fixture: inspect its distinct prompt, then execute its real CLI/store test.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-769FE6B024',
  title: 'Relaunch fixture does not start the same goal first',
  async run(ctx) {
    const file = 'src/agent-mission/mission-relaunch.test.ts';
    const source = readFileSync(join(process.cwd(), file), 'utf8');
    if (!source.includes("prompt: 'a different running mission', cwd: work, outputPath: join(work, 'r.md.tmp')")) {
      return { ok: false, reason: 'running fixture must have a distinct prompt', diff: 'missing distinct running mission prompt' };
    }
    const result = spawnSync(process.execPath, ['test', file], { cwd: process.cwd(), env: { ...process.env, TMPDIR: ctx.universeRoot }, encoding: 'utf8' });
    ctx.recorder.event('relaunch.fixture', { exit: result.status, stderr: result.stderr });
    if (result.error || result.status !== 0) return { ok: false, reason: 'relaunch test failed', diff: String(result.error ?? result.stderr) };
    return { ok: true };
  },
}];
