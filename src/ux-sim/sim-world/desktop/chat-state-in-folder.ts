// CHAT-STATE-IN-FOLDER — At the end of a work step the state note in the folder is brought up to date.
// Drives the real ProjectStore, createSession, recordSessionStepState, ProjectContextReceptor, and
// resolveSessionProjectContext against a fake project folder in ctx.universeRoot.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { ProjectStore } from '../../../project/project-store.js';
import { getProjectKnowledge } from '../../../project/project-knowledge.js';
import { recordSessionStepState, resolveSessionProjectContext } from '../../../project/session-context.js';
import { createSession } from '../../../session/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CHAT-STATE-IN-FOLDER',
    title: 'At the end of a work step the state note in the folder is brought up to date',
    async run(ctx) {
      const configRoot = join(ctx.universeRoot, 'config');
      const stateRoot = join(ctx.universeRoot, 'state');
      const folder = join(ctx.universeRoot, 'alpha-folder');
      mkdirSync(configRoot, { recursive: true });
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(folder, { recursive: true });

      const prevState = process.env.ELANOUS_STATE_DIR;
      setElanousConfigDir(configRoot);
      process.env.ELANOUS_STATE_DIR = stateRoot;

      try {
        const projects = new ProjectStore(configRoot);
        const project = projects.create({ name: 'alpha', primaryFolder: folder });
        const chatA = createSession({ title: 'brain A chat', projectId: project.id });

        const apiKey = 'sk-ant-api03-TESTKEY9876543210';
        const ghToken = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234';
        const urlCred = 'https://alice:hunter2@deploy.example.com/repo';

        const step1 = recordSessionStepState({
          sessionId: chatA.id,
          projectId: project.id,
          stepId: 'step-1',
          brain: 'claude/sonnet',
          status: 'done',
          goal: `Ship checkout with ${apiKey} and login: admin password=supersecretpass`,
          summary: `Built the checkout API endpoint using ${ghToken} and pushed to ${urlCred}`,
          next: 'Add webhook signature check',
          files: ['src/checkout.ts'],
        });

        // Idempotency: repeating the same stepId must not duplicate or fail
        const step1Repeat = recordSessionStepState({
          sessionId: chatA.id,
          projectId: project.id,
          stepId: 'step-1',
          brain: 'claude/sonnet',
          status: 'done',
          summary: 'Should be skipped as duplicate',
        });

        const statePath = join(folder, 'STATE.md');
        const noteAfterStep1 = existsSync(statePath) ? readFileSync(statePath, 'utf8') : '';

        // C2: A new chat with another brain continues from the note
        const chatB = createSession({ title: 'brain B chat', projectId: project.id });
        const ctxB = resolveSessionProjectContext(chatB.id);

        // Failure is not success: a failed step updates Last step as failed, never done
        const step2 = recordSessionStepState({
          sessionId: chatB.id,
          projectId: project.id,
          stepId: 'step-2',
          brain: 'codex/gpt-5',
          status: 'failed',
          goal: 'Add webhook signature check',
          summary: 'Webhook test failed on missing signing secret',
        });
        const noteAfterStep2 = existsSync(statePath) ? readFileSync(statePath, 'utf8') : '';

        const failures: string[] = [];
        const check = (label: string, actual: unknown, expected: unknown) => {
          ctx.recorder.event('desktop.check', { label, actual, expected });
          if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
          }
        };

        // Done-when 1: At the end of a work step the state note in the folder is brought up to date
        check('step 1 wrote STATE.md', step1.ok && step1.written, true);
        check('duplicate stepId was not written twice', step1Repeat.ok && step1Repeat.written === false, true);
        check('STATE.md exists in the project folder', existsSync(statePath), true);
        check('STATE.md carries the step 1 summary', noteAfterStep1.includes('Built the checkout API endpoint'), true);
        check('step 2 failure recorded', step2.ok && step2.written, true);
        check('STATE.md records failure status, not done', noteAfterStep2.includes('**Last step:** failed (chat · codex/gpt-5)'), true);

        // Done-when 2: A new chat with another brain goes on from the note
        check('new chat instructions include STATE.md', Boolean(ctxB?.instructions?.includes('STATE.md')), true);
        check('new chat instructions carry previous summary', Boolean(ctxB?.instructions?.includes('Built the checkout API endpoint')), true);
        check('new chat panelInstructions carry next step', Boolean(ctxB?.panelInstructions?.includes('Add webhook signature check')), true);

        // Done-when 3: The note never holds keys or logins
        check('STATE.md never holds Anthropic API key', noteAfterStep1.includes('TESTKEY9876543210'), false);
        check('STATE.md never holds GitHub token', noteAfterStep1.includes('ABCDEFGHIJKLMNOPQRSTUVWXYZ1234'), false);
        check('STATE.md never holds URL password', noteAfterStep1.includes('hunter2'), false);
        check('STATE.md never holds login username', noteAfterStep1.includes('admin'), false);
        check('STATE.md never holds login password', noteAfterStep1.includes('supersecretpass'), false);

        ctx.recorder.event('simkit.metric', {
          tasks: 3,
          completed: failures.length === 0 ? 3 : 0,
          hints: 0,
          calls: 3,
          costUsd: 0,
          timeMs: 1,
        });

        return failures.length ? simWorldFailure(failures[0]!, failures.join('\n')) : { ok: true };
      } finally {
        try { getProjectKnowledge().close(); } catch { /* ignore */ }
        resetElanousConfigDir();
        if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevState;
      }
    },
  },
];
