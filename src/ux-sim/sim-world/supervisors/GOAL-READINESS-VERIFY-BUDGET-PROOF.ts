// READINESS-VERIFY-BUDGET — 12-22 HQ load 45: the readiness graph's verify reads one file, and was stopped at 5 s before it had started.
// The sweep's result was good; the run was «failed». Real: the shipped recipe's command and limit. Replaced: `bun`, by one that starts slowly.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const SCENES = ['slow-start', 'stuck', 'fits-the-lane'] as const;
export type Scene = typeof SCENES[number];
const read = (path: string) => parse(readFileSync(join(policiesDir(), '..', path), 'utf8')) as Record<string, any>;
const STARTS_MS = 5_600; // not-policy: the slowest verify start measured on 12-22 was 5.59 s

export function redOf(scene: Scene): string | null {
  const recipes = read('triggers/recipes.yaml');
  const limit = (node: string): number => recipes[`host-readiness-${node}`].timeout_ms;
  if (scene === 'fits-the-lane') {
    const lane = read('policies/trigger-registry.yaml').run_concurrency.reflex_lane.run_timeout_sec as number, sum = ['sweep', 'verify', 'autopsy'].reduce((s, n) => s + limit(n), 0) / 1_000;
    return sum < lane ? null : `the three steps may take ${sum} s, the lane stops the run at ${lane} s`;
  }
  const dir = mkdtempSync(join(tmpdir(), 'ready-verify-'));
  try {
    // `stuck` runs at a hundredth of the shipped limit: a start that never ends is still stopped
    const scale = scene === 'stuck' ? 100 : 1;
    writeFileSync(join(dir, 'bun'), `#!/bin/sh\nsleep ${scene === 'stuck' ? 20 : STARTS_MS / 1_000}\necho '{"outcome":"ok","measured":11,"ready":11}'\n`, { mode: 0o755 });
    const r = spawnSync('sh', ['-c', `exec ${recipes['host-readiness-verify'].command.replace(/^bun /u, `${dir}/bun `)}`], { encoding: 'utf8', timeout: limit('verify') / scale, env: { ...process.env, ELANOUS_GRAPH_DIR: dir } });
    const ok = r.status === 0 && r.stdout.includes('"outcome":"ok"');
    return ok === (scene === 'slow-start') ? null : JSON.stringify({ status: r.status, signal: r.signal, out: r.stdout });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = SCENES.map(scene => ({
  id: `GOAL-READINESS-VERIFY-BUDGET-PROOF${scene === 'slow-start' ? '' : `-${scene.toUpperCase()}`}`,
  title: `The readiness verify step outlives a slow process start: ${scene}`,
  async run() { const red = redOf(scene); return red ? simWorldFailure(red) : { ok: true }; },
}));
