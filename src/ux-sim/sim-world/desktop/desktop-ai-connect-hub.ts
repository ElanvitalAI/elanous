// DESKTOP-AI-CONNECT-HUB (대표 12-10 20:2x/20:3x · Figma 78-2 L1~L5 · S1~S4) — the desktop «Connect your AI» step is ONE provider list read
// from `eln ai --json`, on the real first-run state machine (fixture: apps/desktop/src/first-run-ai-list.fixture.ts):
//   DESKTOP-AI-CONNECT-HUB    rows from the JSON · a found row ✓ without a question · [Enter key] → `ai key --provider` on stdin, the
//                             key never in a view or the log · the special code turns the rows it gives ✓
//   DESKTOP-AI-CONNECT-HUB-2  [Continue] with nothing found → the step is skipped with the no-AI choices (Gemini free first) and the
//                             app still opens
import assert from 'node:assert/strict';
import { brain, last, ROWS, SECRET, until, world } from '../../../../apps/desktop/src/first-run-ai-list.fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-AI-CONNECT-HUB',
    title: 'One provider list: found ✓ · a key on stdin (never shown) · the special code fills its rows',
    async run(ctx) {
      const w = world({ codex: 'signed in' });
      const run = w.setup.start();
      await until(() => !!last(w).aiList);
      assert.deepEqual(last(w).aiList!.rows.map((r) => r.id), ROWS);
      assert.ok(!w.calls.some((c) => c.startsWith('onboarding sign-in')), 'nothing asked for a row already found');
      await w.setup.answerAiKey('openrouter', SECRET);
      assert.ok(w.inputs.includes(`${SECRET}\n`) && !JSON.stringify(w.views).includes(SECRET) && !w.setup.logText().includes(SECRET));
      await w.setup.answerAiCode('K7Q-2MX');
      assert.equal(last(w).aiList!.code.connected, true);
      w.setup.answerAiContinue(); await run;
      assert.equal(brain(w).status, 'done');
      ctx.recorder.event('desktop.ai-connect.list', { found: last(w).steps.length });
      return { ok: true };
    },
  },
  {
    id: 'DESKTOP-AI-CONNECT-HUB-2',
    title: 'Continue with nothing found → skipped with the no-AI choices · the app opens',
    async run(ctx) {
      const w = world({});
      const run = w.setup.start();
      await until(() => !!last(w).aiList);
      assert.equal(last(w).aiList!.options![0]!.id, 'free-gemini');
      w.setup.answerAiContinue(); await run;
      assert.equal(brain(w).status, 'skipped');
      assert.ok(w.calls.some((c) => c.startsWith('open ')));
      ctx.recorder.event('desktop.ai-connect.none', {});
      return { ok: true };
    },
  },
];
