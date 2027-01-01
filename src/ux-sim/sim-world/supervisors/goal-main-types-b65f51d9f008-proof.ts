import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { runHostPathLiteralsGate } from '../../../../scripts/ratchets/host-path-literals.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-B65F51D9F008-PROOF',
  title: 'Host path gate test uses its real options type',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const target = 'src/ux-sim/fleet-batch-ready-no-workrepo-host-path.test.ts';
    const check = spawnSync(resolve(root, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022',
      '--module', 'esnext', '--moduleResolution', 'bundler', '--types', 'bun-types', target,
    ], { cwd: root, encoding: 'utf8', timeout: 30000, env: { ...process.env, TMPDIR: ctx.universeRoot } });
    if (check.status !== 0) return simWorldFailure('C1 target typecheck failed', `${check.stdout}\n${check.stderr}\n${check.error ?? ''}`);
    const logs: string[] = [];
    const clean = runHostPathLiteralsGate({ diff: '', files: { 'graphs/example.yaml': { before: '', after: 'path: relative/file' } }, log: line => logs.push(line) });
    const bad = runHostPathLiteralsGate({ diff: '', files: { 'graphs/example.yaml': { before: '', after: 'path: ~/unexpected/file' } }, log: line => logs.push(line) });
    if (clean !== 0 || bad !== 1) return simWorldFailure('host path gate must accept clean paths and reject host paths', JSON.stringify({ clean, bad, logs }));
    ctx.recorder.event('host-path-typecheck', { status: check.status, clean, bad });
    return { ok: true };
  },
}];
