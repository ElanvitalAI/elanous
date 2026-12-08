// SIM-WORLD harness · GATE-HOST-PREGATE (cell CHILD-HARNESS-BATCH-REMOTE-SPAWN-5-1). The gate-host pregate path
// judges a PR by running its focused tests for real and typechecking the changed files. This scene exercises that
// path on the refreshed remote-spawn slice:
//   1. the REAL co-located regression test (src/harness/self-send-remote.test.ts) runs with the real bun binary
//      against the real repo tree — exactly the focused stage of pregate;
//   2. the REAL changed-file typecheck entry `bun run scripts/ci-typecheck-changed.ts --local` runs — the gate
//      derives its own changed-file scope from merge-base(origin/main), so it takes no file arguments.
// The scene expectation row (worlds/expect/harness/remote-child-test-universe-1.json) is GREEN for GATE-HOST-PREGATE;
// a failing focused run or a typecheck error turns the scene RED with the real observed reason. The scene never
// fabricates a verdict: it reports what the real commands did and lets the kernel judge.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const cell = 'CHILD-HARNESS-BATCH-REMOTE-SPAWN-5-1';
const FOCUSED_TEST = 'src/harness/self-send-remote.test.ts';

/** One pregate-path step: run a real command, keep its exit code and a bounded tail for the receipt. */
export interface GateHostStepRun { readonly exit: number; readonly tail: string }

function runStep(cmd: string, argv: readonly string[]): GateHostStepRun {
  const p = spawnSync(cmd, [...argv], { cwd: REPO_ROOT, timeout: 300_000, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const text = `${p.stdout ?? ''}${p.stderr ?? ''}`;
  const lines = text.split('\n').filter(Boolean).slice(-12).join('\n');
  return { exit: p.status ?? 128, tail: p.error ? `spawn-error: ${p.error.message}\n${lines}` : lines };
}

/** The gate-host pregate checks: focused regression test green ⊕ changed-file typecheck clean. */
export function runGateHostPregate(
  runFocused: (testFile: string) => GateHostStepRun = (t) => runStep('bun', ['test', t]),
  runChangedTypecheck: () => GateHostStepRun = () => runStep('bun', ['run', 'scripts/ci-typecheck-changed.ts', '--local']),
): SimWorldScenarioOutcome {
  const focused = runFocused(FOCUSED_TEST);
  const typecheck = runChangedTypecheck();
  if (focused.exit !== 0) {
    return { ok: false, reason: 'focused tests failed', diff: `exit ${focused.exit}\n${focused.tail}` };
  }
  if (typecheck.exit !== 0) {
    return { ok: false, reason: 'changed-file typecheck failed', diff: `exit ${typecheck.exit}\n${typecheck.tail}` };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-HOST-PREGATE',
  title: 'Refreshed remote-spawn expectations pass gate-host pregate',
  async run(ctx) {
    const outcome = runGateHostPregate();
    ctx.recorder.event('gate-host-pregate', {
      cell, focusedFile: FOCUSED_TEST, outcome: outcome.ok ? 'green' : 'red',
      reason: outcome.ok ? 'focused ⊕ changed-file typecheck both clean on the real pregate path' : undefined,
    });
    return outcome;
  },
}];
