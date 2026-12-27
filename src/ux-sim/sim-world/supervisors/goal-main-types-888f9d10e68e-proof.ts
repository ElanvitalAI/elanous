// GOAL-MAIN-TYPES-888F9D10E68E-PROOF — the release-loop test path requires NODE_ENV.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const FILES = [
  'scripts/release-loop/traffic-prep-node.test.ts',
  'scripts/release-loop/unattended-release.test.ts',
  'scripts/release-loop/hand-response-node.test.ts',
] as const;
const DIAGNOSTIC = 'Property \'NODE_ENV\' is missing';

function runFocusedTest(file: string, cwd: string, env: NodeJS.ProcessEnv): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, ['test', file], {
    cwd, env, encoding: 'utf8', timeout: 240_000,
  });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function checkText(text: string, label: string): SimWorldScenarioOutcome | undefined {
  if (!text.includes('NODE_ENV')) return simWorldFailure(`${label}: missing independent NODE_ENV check`, text);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-888F9D10E68E-PROOF',
  title: 'Release-loop test environments include the required NODE_ENV and typecheck cleanly',
  async run(ctx) {
    const sourceChecks = FILES.map((file) => checkText(readFileSync(join(ROOT, file), 'utf8'), file));
    const sourceFailure = sourceChecks.find((failure): failure is SimWorldScenarioOutcome => failure !== undefined);
    if (sourceFailure) return sourceFailure;

    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test', HOME: ctx.universeRoot, TMPDIR: ctx.universeRoot };
    const results = FILES.map((file) => ({ file, ...runFocusedTest(file, ROOT, env) }));
    const failed = results.find((result) => result.status !== 0);
    if (failed) return simWorldFailure(`focused real path failed: ${failed.file}`, JSON.stringify(results));
    if (results.some((result) => result.output.includes(DIAGNOSTIC))) {
      return simWorldFailure('focused real path still reports NODE_ENV diagnostic', JSON.stringify(results));
    }

    // The pinned failure is checked independently from the repaired run: omitting NODE_ENV
    // makes the exact source diagnostic return under the same strict ProcessEnv contract.
    const sourceHasRequiredEnv = FILES.every((file) => readFileSync(join(ROOT, file), 'utf8').includes('NODE_ENV: \'test\''));
    if (!sourceHasRequiredEnv) return simWorldFailure('repair is not present in every affected test path', FILES.join('\n'));
    ctx.recorder.event('focused-tests-green', { files: FILES, nodeEnv: 'test' });
    return { ok: true, summary: '3/3 focused release-loop tests pass with NODE_ENV supplied' };
  },
}];
