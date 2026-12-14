// DESKTOP-FIRSTRUN-NO-AI-LOOP (12-14 clean Windows 11 VM · onboarding video shoot) — «Continue» with no AI must lead into the app.
// Before: Continue → «Open Elanous» → main.ts checkDaemon saw the daemon still in setup mode (no brain) → the setup again, forever
// (log: [setup] state=needs-brain · connect your AI: 0 found). Now the answer «no AI yet» is kept in the consent file and checkDaemon
// opens the app while it holds (apps/desktop/src/main.ts setupModeShowsSetup → first-run-setup.ts setupModeOpensApp).
//   FIRSTRUN-NO-AI-OPENS-APP  first run on Windows, nothing found → Continue → app opens · the answer is on disk · a relaunch in setup
//                             mode opens the app (0 setups) · a fresh install (no answer) still shows the setup
//   FIRSTRUN-NO-AI-OPENS-APP-2  edges: the hub still opens (File › Connect AI Subscription… runs the setup whatever the answer says) ·
//                             connecting an AI clears the answer
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConsentFile, writeConsentFile } from '../../../../apps/desktop/src/first-run-host.js';
import { setupModeOpensApp } from '../../../../apps/desktop/src/first-run-setup.js';
import { brain, last, until, world } from '../../../../apps/desktop/src/first-run-ai-list.fixture.js';
import type { SimWorldScenario } from '../types.js';

/** A Windows desktop whose consent answers live in a real file (the app's userData consent file). */
function pc(found: Record<string, string>, file: string) {
  const w = world(found, { win: true, device: 'PC' });
  w.deps.readConsent = () => readConsentFile(file);
  w.deps.writeConsent = (value) => writeConsentFile(file, value);
  return w;
}

/** main.ts checkDaemon with the daemon up in setup mode (no brain): the setup again, or the app. */
function appStart(file: string): 'setup' | 'app' {
  const health = { up: true, setupMode: true };
  return health.up && health.setupMode && !setupModeOpensApp(readConsentFile(file)) ? 'setup' : 'app';
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FIRSTRUN-NO-AI-OPENS-APP',
    title: 'First run, no AI → Continue → the app opens · a relaunch in setup mode opens the app again (no setup loop)',
    async run(ctx) {
      const dir = mkdtempSync(join(tmpdir(), 'firstrun-no-ai-'));
      try {
        const file = join(dir, 'consent.json');
        assert.equal(appStart(file), 'setup', 'a fresh install (no answer yet) shows the setup');
        writeConsentFile(file, { account: 'not-now' });
        const w = pc({}, file);
        const run = w.setup.start();
        await until(() => !!last(w).aiList);
        assert.equal(last(w).aiList!.found, 0);
        w.setup.answerAiContinue(); await run;
        assert.equal(brain(w).status, 'skipped');
        assert.ok(w.calls.some((c) => c.startsWith('open ')), 'Continue with no AI opens the app');
        assert.deepEqual(readConsentFile(file), { account: 'not-now', ai: 'none' }, 'the answer is kept on disk');
        const starts = [appStart(file), appStart(file), appStart(file)];
        assert.deepEqual(starts, ['app', 'app', 'app'], 'every later start in setup mode opens the app — 0 setups (the loop is gone)');
        ctx.recorder.event('desktop.firstrun.no-ai', { starts, consent: readConsentFile(file) });
        return { ok: true };
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
  },
  {
    id: 'FIRSTRUN-NO-AI-OPENS-APP-2',
    title: 'Edges: the hub still opens with «no AI yet» · connecting an AI clears the answer',
    async run(ctx) {
      const dir = mkdtempSync(join(tmpdir(), 'firstrun-no-ai-2-'));
      try {
        const file = join(dir, 'consent.json');
        writeConsentFile(file, { account: 'not-now', ai: 'none' });
        // File › Connect AI Subscription… runs the setup itself — the answer never hides the provider list
        const w = pc({ codex: 'signed in' }, file);
        const run = w.setup.start();
        await until(() => !!last(w).aiList);
        assert.ok(last(w).aiList!.rows.length > 0, 'the hub opens even though the answer says «no AI yet»');
        w.setup.answerAiContinue(); await run;
        assert.equal(brain(w).status, 'done');
        assert.deepEqual(readConsentFile(file), { account: 'not-now' }, 'an AI connected → the «no AI yet» answer is gone');
        assert.equal(appStart(file), 'setup', 'with the answer gone, setup mode means the setup again (a daemon with a brain is never in setup mode)');
        ctx.recorder.event('desktop.firstrun.no-ai.edges', { consent: readConsentFile(file) });
        return { ok: true };
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
  },
];
