import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { runHostPathLiteralsGate } from '../../../../scripts/ratchets/host-path-literals.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-AAB4744BA436-PROOF',
  title: 'Host path test uses the supported gate options',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const target = 'src/ux-sim/fleet-batch-ready-no-workrepo-host-path.test.ts';
    const check = spawnSync(resolve(root, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022',
      '--module', 'esnext', '--moduleResolution', 'bundler', '--types', 'bun-types', target,
    ], { cwd: root, encoding: 'utf8', timeout: 30000, env: { ...process.env, TMPDIR: ctx.universeRoot } });
    if (check.status !== 0) return simWorldFailure('target typecheck failed', `${check.stdout}\n${check.stderr}\n${check.error ?? ''}`);
    const clean = runHostPathLiteralsGate({ diff: '', files: { 'graphs/example.yaml': { before: '', after: 'path: relative/file' } }, log: () => {} });
    const bad = runHostPathLiteralsGate({ diff: '', files: { 'graphs/example.yaml': { before: '', after: 'path: ~/unexpected/file' } }, log: () => {} });
    if (clean !== 0 || bad !== 1) return simWorldFailure('host path gate results differ', JSON.stringify({ clean, bad }));
    ctx.recorder.event('host-path-check', { status: check.status, clean, bad });
    return { ok: true };
  },
}];
