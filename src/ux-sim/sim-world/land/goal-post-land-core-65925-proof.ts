import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';

const TEST_FILE = 'apps/pwa/src/components/chat/ChatLayout.test.tsx';
const REGRESSION_TEST = 'a completed turn from a previous session does not hide the next session or own its Stop';
const FIFO_TEST = 'each completed turn starts exactly the next queued turn in FIFO order';

async function runFocusedTest(root: string, name: string): Promise<{ exit: number; output: string }> {
  const child = Bun.spawn(sceneChildTestCommand([TEST_FILE, '-t', name]), {
    cwd: root,
    env: sceneChildTestEnv(),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [exit, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exit, output: stdout + stderr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-65925-PROOF',
  title: 'Post-land 65925 clears prior-session turn ownership without hiding foreign replies',
  async run(ctx) {
    const root = fileURLToPath(new URL('../../../../', import.meta.url));
    const c1 = await runFocusedTest(root, REGRESSION_TEST);
    const e1 = await runFocusedTest(root, FIFO_TEST);
    const c1Pass = c1.exit === 0 && c1.output.includes(`(fail) ${REGRESSION_TEST}`) === false && c1.output.includes('1 pass') && c1.output.includes('0 fail');
    const e1Pass = e1.exit === 0 && e1.output.includes(`(fail) ${FIFO_TEST}`) === false && e1.output.includes('1 pass') && e1.output.includes('0 fail');
    const u1Pass = c1.exit === 0 && c1.output.includes('1 pass') && c1.output.includes('0 fail');
    ctx.recorder.event('post-land-core-65925.proof', {
      C1: c1Pass,
      E1: e1Pass,
      U1: u1Pass,
      regression: c1.output,
      preserved: e1.output,
    });
    if (!c1Pass) return simWorldFailure('C1: the real ChatLayout regression test did not pass', c1.output);
    if (!e1Pass) return simWorldFailure('E1: the existing FIFO behavior did not pass', e1.output);
    if (!u1Pass) return simWorldFailure('U1: the synthetic cross-session test was not exercised', c1.output);
    return { ok: true };
  },
}];
