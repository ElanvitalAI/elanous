import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'node:child_process';
import { SEAT_UPDATE_EXIT_CODE, TYPING_QUIET_MS } from '../../../seat/inplace-update.js';
import { launchArgv, runSeatLauncher } from '../../../seat/seat-launcher.js';
import { restoreSeatCarry, seatInPlaceTick, type SeatInPlacePorts } from '../../../tui/seat-inplace-wire.js';
import { mockSeatPtySequence } from '../../mock-seat-pty-sequence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

function writeLauncherEntry(installRoot: string, versionDir: string, commit: string, root: string): void {
  const entryDir = join(installRoot, versionDir, 'node_modules', 'elanous', 'bin');
  mkdirSync(entryDir, { recursive: true });
  writeFileSync(join(installRoot, versionDir, 'install.json'), JSON.stringify({ commit, version: '0.4.28' }));
  const entryBody = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
if (process.argv.includes('--version')) {
  console.log('0.4.28');
  process.exit(0);
}
if (!process.argv.includes('--tui')) {
  await import(${JSON.stringify(join(REPO_ROOT, 'bin', 'elanous.mjs'))});
} else {
  const root = ${JSON.stringify(root)};
  const versionDir = ${JSON.stringify(versionDir)};
  const origSetInterval = globalThis.setInterval;
  const origDateNow = Date.now;
  let tickCount = 0;
  let inplaceTimer = null;
  Date.now = () => origDateNow() + (existsSync(join(root, 'advance-clock')) ? ${TYPING_QUIET_MS + 5_000} : 0);
  globalThis.setInterval = ((fn, ms, ...args) => {
    if (ms === 30_000 && String(fn).includes('seatInPlaceTick')) {
      writeFileSync(join(root, 'inplace-armed'), versionDir);
      const poll = origSetInterval(() => {
        const next = tickCount + 1;
        if (existsSync(join(root, 'tick-' + next))) {
          tickCount = next;
          try { fn(); } finally { writeFileSync(join(root, 'tick-done-' + next), versionDir); }
        }
      }, 20);
      inplaceTimer = poll;
      return poll;
    }
    return origSetInterval(fn, ms, ...args);
  });
  const sessions = await import(${JSON.stringify(join(REPO_ROOT, 'src', 'session', 'index.ts'))});
  const { showNextTui } = await import(${JSON.stringify(join(REPO_ROOT, 'src', 'tui', 'entry.ts'))});
  let resumeSessionId;
  const rIdx = process.argv.indexOf('--resume');
  if (rIdx >= 0 && process.argv[rIdx + 1]) resumeSessionId = process.argv[rIdx + 1];
  if (!resumeSessionId && versionDir === 'v-old') {
    const created = sessions.createSession({ source: 'tui', title: 'director-restart-proof' });
    sessions.appendMessage(created.id, { role: 'user', content: 'prior context' });
    sessions.appendMessage(created.id, { role: 'assistant', content: 'prior reply' });
    resumeSessionId = created.id;
    writeFileSync(join(root, 'session-id'), resumeSessionId);
  }
  appendFileSync(join(root, 'launches.jsonl'), JSON.stringify({ versionDir, argv: process.argv.slice(2), resumeSessionId }) + '\\n');
  try {
    await showNextTui({
      resumeSessionId,
      sidetabMode: 'off',
      queueWakeBarrierForTest: async (state) => {
        if (versionDir === 'v-old' && existsSync(join(root, 'hold-wake')) && state.queued > 0) {
          writeFileSync(join(root, 'barrier-hit'), String(state.queued));
          while (!existsSync(join(root, 'barrier-release'))) {
            await new Promise((r) => setTimeout(r, 20));
          }
        }
      },
    });
  } finally {
    if (inplaceTimer) clearInterval(inplaceTimer);
    Date.now = origDateNow;
    globalThis.setInterval = origSetInterval;
  }
  const { exitTuiRun } = await import(${JSON.stringify(join(REPO_ROOT, 'src', 'index.ts'))});
  await exitTuiRun();
}
`;
  writeFileSync(join(entryDir, 'elanous.mjs'), entryBody);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELN-OP-TUI-RESTART-NEW-BUILD-PROOF',
  title: 'DIRECTOR drains the person queue before switching and restores only in the resumed session',
  async run(ctx) {
    const queue = [
      { kind: 'user', text: 'check the train' },
      { kind: 'notice', text: 'installed', source: 'rail' },
    ];
    const leaves: string[] = [];
    const delivered: string[] = [];
    let draft = 'follow up';
    const ports: SeatInPlacePorts = {
      seat: 'DIRECTOR', sessionId: () => 'conversation', carryRoot: ctx.universeRoot, installRoot: ctx.universeRoot,
      runningCommit: 'old', installedCommit: () => 'new', busy: () => false, capsulesActive: () => false,
      now: () => TYPING_QUIET_MS, lastHumanKeyAt: () => 0, draft: () => draft, setDraft: text => { draft = text; },
      queueItems: () => queue, enqueuePerson: text => delivered.push(text),
      enqueueNotice: (text, source) => delivered.push(source + ':' + text),
      provider: () => undefined, durableFiles: () => ({}), releaseWindow: () => null, probe: () => true,
      leave: id => leaves.push(id), card: body => delivered.push(body), log() {},
    };
    const memo = { failed: new Set<string>(), probeFailures: new Map<string, number>(), leaving: false };
    const pending = seatInPlaceTick(ports, memo);
    const premature = [...leaves];
    queue.shift(); // the turn answering the queued line completed
    const idle = seatInPlaceTick(ports, memo);
    const argv = launchArgv(['--resume', 'previous'], leaves.at(-1) ?? null);

    // The replacement TUI starts empty. A boot without a session must not consume another conversation's carry.
    draft = '';
    queue.length = 0;
    const boot = { ...ports, runningCommit: 'new', sessionId: () => argv.at(-1) ?? null };
    const unbound = restoreSeatCarry({ ...boot, sessionId: () => null }).restored;
    const resumed = restoreSeatCarry(boot).restored;
    const replay = restoreSeatCarry(boot).restored;
    const seen = { pending, premature, idle, leaves, argv, unbound, resumed, replay, draft, delivered };
    ctx.recorder.event('director-resume', seen);
    const expected = {
      pending: { action: 'wait', reason: 'queued-person-line' }, premature: [],
      idle: { action: 'go', toCommit: 'new' }, leaves: ['conversation'], argv: ['--resume', 'conversation'],
      unbound: false, resumed: true, replay: false, draft: 'follow up', delivered: ['rail:installed'],
    };
    const existingOk = isDeepStrictEqual(seen, expected);

    // C1 + E1 + U1 through the shipped TUI entry (showNextTui + exitTuiRun + runSeatLauncher).
    const shippedRoot = join(ctx.universeRoot, 'shipped-tui');
    const installRoot = join(shippedRoot, 'install');
    const sessionsRoot = join(shippedRoot, 'sessions');
    const hqRoot = join(shippedRoot, 'hq');
    mkdirSync(shippedRoot, { recursive: true });
    mkdirSync(installRoot, { recursive: true });
    mkdirSync(sessionsRoot, { recursive: true });
    mkdirSync(hqRoot, { recursive: true });
    writeFileSync(join(shippedRoot, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));

    let headSha = 'old-head';
    try { headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(); } catch { /* fallback */ }
    const newCommit = 'new-build-99999999999999999999999999999999';
    writeLauncherEntry(installRoot, 'v-old', headSha, shippedRoot);
    writeLauncherEntry(installRoot, 'v-new', newCommit, shippedRoot);
    symlinkSync(join(installRoot, 'v-old'), join(installRoot, 'current'));

    let launchIndex = 0;
    let vOldExitCode: number | null = null;
    let vNewExitCode: number | null = null;
    let vNewScreen = '';
    let unboundBeforeResume: boolean | null = null;
    let launcherRc = -1;
    let launches: Array<{ versionDir?: string; resumeSessionId?: string }> = [];

    try {
      launcherRc = await runSeatLauncher({
        installRoot,
        args: ['--tui', 'next'],
        sessionId: () => {
          const idFile = join(shippedRoot, 'session-id');
          return existsSync(idFile) ? readFileSync(idFile, 'utf8').trim() : null;
        },
        maxLaunches: 2,
        run: async (command, argv, env) => {
          launchIndex += 1;
          const childEnv: Record<string, string> = {
            ELANOUS_SEAT_LAUNCHER: env.ELANOUS_SEAT_LAUNCHER ?? '1',
            ELANOUS_TRACK: 'DIRECTOR',
            ELANOUS_CONFIG_DIR: shippedRoot,
            ELANOUS_SESSION_ROOT: sessionsRoot,
            ELANOUS_HQ_ROOT: hqRoot,
            ELANOUS_INPLACE_INSTALL_ROOT: installRoot,
            ELANOUS_TEST_FAKE_LLM: '1',
            ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
            ELANOUS_TEST_FAKE_LLM_RESPONSE: 'fake-director-reply',
            ELANOUS_ENV: 'test',
          };
          if (launchIndex === 1) {
            const run1 = await mockSeatPtySequence({
              executable: command,
              args: [...argv],
              root: shippedRoot,
              cols: 100,
              rows: 30,
              env: childEnv,
              quitKeys: '',
              exitTimeoutMs: 20_000,
              ready: {
                label: 'v-old boot',
                until: (screen) => screen.includes('prior reply') && screen.includes('❯') && existsSync(join(shippedRoot, 'inplace-armed')),
                timeoutMs: 30_000,
              },
              steps: [
                {
                  label: 'synthetic restart event + queued person line held',
                  chunks: ['hold turn\r', 'queued check\r'],
                  gapMs: 80,
                  until: () => {
                    if (!existsSync(join(shippedRoot, 'hold-wake'))) writeFileSync(join(shippedRoot, 'hold-wake'), '1');
                    return existsSync(join(shippedRoot, 'barrier-hit'));
                  },
                  timeoutMs: 30_000,
                },
                {
                  label: 'tick while queued waits (no premature exit)',
                  text: () => {
                    unlinkSync(join(installRoot, 'current'));
                    symlinkSync(join(installRoot, 'v-new'), join(installRoot, 'current'));
                    writeFileSync(join(shippedRoot, 'tick-1'), '1');
                    return '';
                  },
                  enter: false,
                  until: () => existsSync(join(shippedRoot, 'tick-done-1')),
                  timeoutMs: 30_000,
                },
                {
                  label: 'drain queue',
                  text: () => {
                    writeFileSync(join(shippedRoot, 'barrier-release'), '1');
                    return '';
                  },
                  enter: false,
                  until: (screen) => screen.includes('queued check') && (screen.split('fake-director-reply').length - 1) >= 2 && screen.includes('❯'),
                  timeoutMs: 30_000,
                },
                {
                  label: 'type draft',
                  text: 'follow up draft',
                  enter: false,
                  until: 'follow up draft',
                  timeoutMs: 15_000,
                },
                {
                  label: 'tick after drain restarts into new build',
                  text: () => {
                    writeFileSync(join(shippedRoot, 'advance-clock'), '1');
                    writeFileSync(join(shippedRoot, 'tick-2'), '1');
                    return '';
                  },
                  enter: false,
                  until: () => existsSync(join(shippedRoot, 'tick-done-2')),
                  timeoutMs: 30_000,
                },
              ],
            });
            vOldExitCode = run1.exitCode;
            return run1.exitCode ?? 1;
          }

          // Between v-old exit(75) and v-new --resume boot: an unbound boot must NOT consume the carry (#49045).
          const unboundPorts: SeatInPlacePorts = {
            ...ports,
            carryRoot: shippedRoot,
            installRoot,
            runningCommit: newCommit,
            sessionId: () => null,
            durableFiles: () => ({}),
          };
          unboundBeforeResume = restoreSeatCarry(unboundPorts).restored;

          const run2 = await mockSeatPtySequence({
            executable: command,
            args: [...argv],
            root: shippedRoot,
            cols: 100,
            rows: 30,
            env: childEnv,
            exitTimeoutMs: 20_000,
            ready: {
              label: 'v-new resumed boot',
              until: (screen) => screen.includes('queued check') && screen.includes('❯'),
              timeoutMs: 30_000,
            },
            steps: [
              {
                label: 'verify restored draft and conversation context',
                keys: '',
                until: (screen) => screen.includes('queued check') && screen.includes('prior context') && screen.includes('❯'),
                timeoutMs: 15_000,
              },
            ],
          });
          vNewExitCode = run2.exitCode;
          vNewScreen = run2.frames.at(-1)?.screen ?? '';
          return run2.exitCode ?? 1;
        },
      });
      if (existsSync(join(shippedRoot, 'launches.jsonl'))) {
        launches = readFileSync(join(shippedRoot, 'launches.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      }
    } finally {
      rmSync(shippedRoot, { recursive: true, force: true });
    }

    const shippedSeen = {
      launcherRc,
      launchIndex,
      vOldExitCode,
      vNewExitCode,
      unboundBeforeResume,
      restoredDraftOnScreen: vNewScreen.includes('follow up draft'),
      resumedQueueTurnOnScreen: vNewScreen.includes('queued check'),
      resumedPriorContextOnScreen: vNewScreen.includes('prior context'),
      restartedIntoNewInstall: launches.length === 2 && launches[0]?.versionDir === 'v-old' && launches[1]?.versionDir === 'v-new',
      resumedSameSession: launches.length === 2 && Boolean(launches[0]?.resumeSessionId) && launches[1]?.resumeSessionId === launches[0]?.resumeSessionId,
    };
    ctx.recorder.event('director-shipped-restart', shippedSeen);
    const shippedExpected = {
      launcherRc: 0,
      launchIndex: 2,
      vOldExitCode: SEAT_UPDATE_EXIT_CODE,
      vNewExitCode: 0,
      unboundBeforeResume: false,
      restoredDraftOnScreen: true,
      resumedQueueTurnOnScreen: true,
      resumedPriorContextOnScreen: true,
      restartedIntoNewInstall: true,
      resumedSameSession: true,
    };
    const shippedOk = isDeepStrictEqual(shippedSeen, shippedExpected);
    if (!shippedOk) {
      return simWorldFailure(JSON.stringify({ seen: shippedSeen, expected: shippedExpected }), 'DIRECTOR shipped TUI restart');
    }
    return existingOk ? { ok: true }
      : simWorldFailure(JSON.stringify({ seen, expected }), 'DIRECTOR resume');
  },
}];
