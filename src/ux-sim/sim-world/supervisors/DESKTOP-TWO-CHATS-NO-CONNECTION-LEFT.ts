import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// 칸: DESKTOP-TWO-CHATS-NO-CONNECTION-LEFT · SCENE-AUTHOR-8D2A586FD3B35C9CE7FDBD84
// Review of landed change #54829 at 71cdfeb94acee0397d48831a337e3b4b15ed12eb.
// Files to change: apps/desktop/src/main.ts, apps/desktop/src/shell/shell.contract.ts (changed by #54829 and named in this cell).

const launcher = join(import.meta.dir, 'DESKTOP-TWO-CHATS-NO-CONNECTION-LEFT-launch.ts');
const expectedAnswers = [
  { page: 'chat-page-a', request: 'hello from chat A', answer: 'answer:hello from chat A' },
  { page: 'chat-page-b', request: 'hello from chat B', answer: 'answer:hello from chat B' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-TWO-CHATS-NO-CONNECTION-LEFT',
  title: 'Two open desktop chat pages both receive answers',
  async run(ctx) {
    const work = mkdtempSync(join(ctx.universeRoot, `desktop-two-chats-${ctx.seed}-`));
    const runLauncher = (mutation?: string) => Bun.spawnSync(
      [process.execPath, launcher, work, ...(mutation ? [mutation] : [])],
      { cwd: join(import.meta.dir, '../../../..'), timeout: 30_000, stdout: 'pipe', stderr: 'pipe' },
    );
    try {
      const normal = runLauncher();
      const normalStdout = normal.stdout.toString();
      const normalStderr = normal.stderr.toString();
      ctx.recorder.event('desktop.two-chats.answers', {
        exitCode: normal.exitCode,
        stdout: normalStdout.trim(),
        stderr: normalStderr.trim(),
      });
      if (normal.exitCode !== 0) return simWorldFailure(`real entry point failed: ${normalStderr || normalStdout}`);
      const observed = JSON.parse(normalStdout) as { answers?: unknown };
      if (JSON.stringify(observed.answers) !== JSON.stringify(expectedAnswers)) {
        return simWorldFailure(`two chat pages did not receive literal answers: ${JSON.stringify(observed.answers)}`);
      }

      const invalidInput = (observed as { invalidInput?: unknown }).invalidInput;
      if (JSON.stringify(invalidInput) !== JSON.stringify({ status: 400, body: { error: 'bad_request', reason: 'userText or userContent required' } })) {
        return simWorldFailure(`incomplete chat input: expected 400 bad_request, observed ${JSON.stringify(invalidInput)}`);
      }

      // Counterfactual: disabling the landed switch must make the same real-entry-point proof fail.
      const mutation = runLauncher('disable-connection-fix');
      const mutationOutput = `${mutation.stdout.toString()}${mutation.stderr.toString()}`;
      ctx.recorder.event('desktop.two-chats.disabling-mutation', {
        exitCode: mutation.exitCode,
        failed: mutation.exitCode !== 0,
        output: mutationOutput.trim(),
      });
      if (mutation.exitCode === 0) {
        return simWorldFailure('disabling mutation unexpectedly passed the two-page answer proof');
      }
      if (!mutationOutput.includes('answer:hello from chat A') || !mutationOutput.includes('answer:hello from chat B')) {
        return simWorldFailure(`disabling mutation failed without showing both missing answers: ${mutationOutput}`);
      }
      return { ok: true };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
}];
