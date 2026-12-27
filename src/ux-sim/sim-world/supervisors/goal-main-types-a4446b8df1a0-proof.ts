// MAIN-TYPES-A4446B8DF1A0: compile only the six reported entry points and their dependencies.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as failureInboxScenes } from '../land/GOAL-POST-LAND-CORE-49884-PROOF.js';
import { simWorldScenarios as patrolScenes } from './corefix-52038.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const FILES = [
  'src/ux-sim/sim-world/land/GOAL-POST-LAND-CORE-49884-PROOF.ts',
  'src/ux-sim/sim-world/land/GOAL-POST-LAND-CORE-50650-PROOF.ts',
  'src/ux-sim/sim-world/land/tests-beside-end-in-time.ts',
  'src/ux-sim/sim-world/smart-merge/pr-guard-scenes.test.ts',
  'src/ux-sim/sim-world/supervisors/COREFIX-48506.ts',
  'src/ux-sim/sim-world/supervisors/corefix-52038.ts',
] as const;

function readInputs(paths: readonly string[], read: (path: string) => string): SimWorldScenarioOutcome | null {
  for (const path of paths) {
    try { read(path); } catch (error) { return simWorldFailure(`could not read ${path}: ${String(error)}`); }
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-A4446B8DF1A0-PROOF',
  title: 'Reported scene type errors stay absent',
  async run(ctx) {
    const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
    const unread = readInputs(FILES, read);
    if (unread !== null) return unread;
    const missing = readInputs([resolve(ctx.universeRoot, 'missing-input.ts')], read);
    if (missing === null || missing.ok || !missing.diff.startsWith('could not read ')) return simWorldFailure('missing input was not reported as a read failure');
    const result = spawnSync(resolve(ROOT, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--noEmit', '--skipLibCheck', '--strict', '--module', 'esnext',
      '--moduleResolution', 'bundler', '--target', 'es2022', '--types', 'bun-types', ...FILES,
    ], { cwd: ROOT, encoding: 'utf8', timeout: 90_000, maxBuffer: 4 * 1024 * 1024 });
    if (result.error || result.status !== 0) {
      const diagnostic = (result.stdout || result.stderr || '').trim().split('\n')[0] || 'no compiler diagnostic';
      return simWorldFailure(`targeted typecheck failed: ${result.error?.message ?? `exit ${result.status}`} · ${diagnostic}`);
    }
    const failureInbox = failureInboxScenes[0];
    const patrol = patrolScenes[0];
    if (!failureInbox || !patrol) return simWorldFailure('affected runtime scenes are missing');
    const inboxResult = await failureInbox.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'failure-inbox') });
    if (!inboxResult.ok) return simWorldFailure(`failure-inbox path failed: ${inboxResult.diff}`);
    const patrolResult = await patrol.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'patrol') });
    if (!patrolResult.ok) return simWorldFailure(`fake process patrol failed: ${patrolResult.diff}`);
    ctx.recorder.event('main-types.checked', { files: 6, missingRead: 'failed', failureInbox: 'passed', fakeProcessPatrol: 'passed' });
    return { ok: true };
  },
}];
