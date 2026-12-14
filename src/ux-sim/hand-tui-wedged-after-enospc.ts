import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { listPtyManifestRowsAt } from '../pty-shell/pty-manifest.js';
import { buildHandPool } from '../seat/hand-pool.js';
import { seatStatusOf } from '../els/seat-status.js';
import { createSession, loadSession } from '../session/index.js';
import { sessionLockPath } from '../session/session-lock.js';
import { mockSeatPtySequence } from './mock-seat-pty-sequence.js';

export const enospcScenePolicy = parse(readFileSync(
  new URL('./hand-tui-wedged-after-enospc.policy.yaml', import.meta.url), 'utf8',
)) as {
  entry: string;
  rows: number;
  cols: number;
  streamChunkSize: number;
  streamChunkDelayMs: number;
  stepTimeoutMs: number;
  testTimeoutMs: number;
  debugGlob: string;
  manifest: string;
  seat: string;
  coordinator: string;
  headSeat: string;
  handDepth: number;
};

export async function driveHandTuiAfterEnospc(root: string, inject: boolean) {
  const policy = enospcScenePolicy;
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    onboarding: { completed: true }, errorReports: { enabled: false },
    llm: { memoryJudge: { enabled: false, crossRecall: false } },
  }));
  const sessionRoot = join(root, 'sessions');
  const session = createSession({ source: 'tui', title: 'ENOSPC queue recovery' }, sessionRoot);
  const lock = sessionLockPath(session.id, sessionRoot);
  const arm = join(root, 'arm-enospc');
  const parentFault = join(root, 'parent-enospc');
  const childFault = join(root, 'child-enospc');
  const preload = join(root, 'enospc-preload.cjs');
  const queued = 'QUEUED-ENOSPC-FOLLOWUP';
  const answer = 'The queued turn reached the scripted model and completed.';

  // Each process gets one failed lock-stage write, after the PTY confirms the input
  // is queued. The REPL's failure reaches the TUI, where saving its receipt also fails.
  writeFileSync(preload, `
    const fs = require('node:fs');
    const write = fs.writeFileSync;
    const marker = process.argv.includes('--tui') ? ${JSON.stringify(parentFault)} : ${JSON.stringify(childFault)};
    fs.writeFileSync = function (path, ...args) {
      if (typeof path === 'string' && path.startsWith(${JSON.stringify(lock + '.')}) &&
          path.endsWith('.acq') && fs.existsSync(${JSON.stringify(arm)}) && !fs.existsSync(marker)) {
        write.call(fs, marker, path);
        throw Object.assign(new Error('ENOSPC: simulated session-lock write failure'), {code: 'ENOSPC'});
      }
      return write.call(fs, path, ...args);
    };
    require('node:module').syncBuiltinESMExports();
  `);

  let queuedBeforeFault = false;
  let lastScreen = '';
  let paneTurn: 'busy' | 'idle' | undefined;
  let poolState: 'idle' | 'working' | 'no-pane' | undefined;
  let ptyError: string | undefined;
  try {
    await mockSeatPtySequence({
      executable: process.execPath,
      args: [join(import.meta.dir, policy.entry), '--test={root}', '--config-dir', '{root}',
        '--test-state-dir', '{root}', '--tui', 'next', '--resume', session.id],
      root,
      rows: policy.rows,
      cols: policy.cols,
      env: {
        BUN_OPTIONS: `--preload ${preload}`,
        ELANOUS_SESSION_ROOT: sessionRoot,
        ELANOUS_TEST_FAKE_LLM: '1',
        ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: answer,
        ELANOUS_TEST_FAKE_LLM_CHUNK_SIZE: String(policy.streamChunkSize),
        ELANOUS_TEST_FAKE_LLM_CHUNK_DELAY_MS: String(policy.streamChunkDelayMs),
      },
      ready: { label: 'boot', until: 'Ctrl+Q', timeoutMs: policy.stepTimeoutMs },
      steps: [
        { label: 'first turn streaming', text: 'Start the first turn', until: 'The queued turn reached', timeoutMs: policy.stepTimeoutMs },
        { label: 'queue follow-up', text: queued, timeoutMs: policy.stepTimeoutMs, until: (screen) => {
          if (!/steer|sends after|queued|대기/i.test(screen) || !screen.includes(queued)) return false;
          queuedBeforeFault = true;
          if (inject) writeFileSync(arm, '');
          return true;
        } },
        { label: 'queued input starts a turn', timeoutMs: policy.stepTimeoutMs, until: (screen) => {
          lastScreen = screen;
          const messages = loadSession(session.id, sessionRoot)?.messages ?? [];
          if (!messages.some((row) => row.role === 'user' && row.content.includes(queued))
              || !screen.includes('Turn done')) return false;
          // Sample the live pane before sending Ctrl+Q, so an exit cannot mask a stuck busy state.
          const pane = listPtyManifestRowsAt(join(root, policy.manifest)).find((row) => row.sessionId === session.id);
          paneTurn = pane?.turnState;
          if (!pane?.turnState || pane.turnAt === undefined) return false;
          const status = seatStatusOf({
            exited: false, stalled: false, activityState: pane.turnState === 'busy' ? 'working' : 'idle',
          });
          poolState = buildHandPool({
            now: pane.turnAt,
            seats: new Set([policy.seat]),
            ladder: { hq: policy.headSeat, depthOf: () => policy.handDepth, parentOf: () => policy.coordinator },
            panes: new Map([[policy.seat, { state: status.state, since: pane.turnAt }]]),
            cells: [],
            history: [],
          })[0]?.state;
          return paneTurn === 'idle';
        } },
      ],
    });
  } catch (error) {
    ptyError = String(error);
  }
  const events = [...new Bun.Glob(policy.debugGlob).scanSync({ cwd: root, absolute: true })]
    .flatMap((path) => readFileSync(path, 'utf8').trim().split('\n').flatMap((line) => {
      try {
        return [JSON.parse(line) as { event: string; data?: { code?: string; door?: string; sessionId?: string; turnSessionId?: string } }];
      } catch { return []; }
    }));
  return {
    queuedBeforeFault,
    childFault: existsSync(childFault),
    parentFault: existsSync(parentFault),
    nextTurnStarted: events.some((row) => row.event === 'turn-life:turn-start'
      && row.data?.door === 'queue-user' && row.data?.turnSessionId === session.id),
    loggedEnospc: events.some((row) => row.event === 'reply-failure-persist-failed'
      && row.data?.code === 'ENOSPC' && row.data?.sessionId === session.id),
    toolStatusUnavailable: /Tool status unavailable|도구 상태 확인 불가/.test(lastScreen),
    paneTurn,
    poolState,
    ptyError,
  };
}
