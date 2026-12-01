// ELN-BLOCKED-BANNER-STALE — real Next TUI PTY end-to-end test:
//   1. Turn 1 (update_plan blocked on RunShell) paints «⏸ Blocked: RunShell verification failed — a person is needed».
//   2. Turn 2 (internal ceo-ingress notice turn, Bash probe fails because flag file is absent) keeps the banner and
//      logs tui.blocked-banner reverify-failed (never cleared / never misrecorded as success).
//   3. Cause resolved (flag file created) → Turn 3 (internal ceo-ingress notice turn, Bash probe succeeds) removes the
//      stale Blocked banner from the real Next TUI screen and logs cleared + unblocked-applied in logs/logs.db.
import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CEO_INGRESS_PROTOCOL_VERSION, socketCeoSink, type CeoIngressFrame } from '../agent-events/ceo-ingress.js';
import { ENV_CEO_INGRESS_AUTH, ENV_CEO_INGRESS_SOCKET } from '../agent-events/ceo-ingress-entry.js';
import { mockSeatPtySequence } from '../ux-sim/mock-seat-pty-sequence.js';

const BIN = join(import.meta.dir, '..', '..', 'bin', 'elanous.mjs');
const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir(); // Source: src/tui/capsule-done-wakes-turn-pty-e2e.test.ts
const PTY_ROWS = 30; // Source: src/tui/entry-update-plan-pty.test.ts
const PTY_COLS = 120; // Source: src/tui/entry-update-plan-pty.test.ts
const STEP_TIMEOUT_MS = 30_000; // Source: src/tui/entry-update-plan-pty.test.ts
const TEST_TIMEOUT_MS = 120_000; // Source: src/tui/entry-update-plan-pty.test.ts
const SOCKET_WAIT_MS = 10_000; // Source: src/agent-events/transport.ts ANSWER_TIMEOUT_MS
const SOCKET_POLL_MS = 100; // Source: src/tui/entry-queue-controls-pty.test.ts
const TURN_SETTLE_DELAY_MS = 400; // Source: src/tui/entry-queue-controls-pty.test.ts

async function waitForFile(path: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${path}`);
    await Bun.sleep(SOCKET_POLL_MS);
  }
}

describe('blocked_banner_stale PTY E2E (ELN-BLOCKED-BANNER-STALE)', () => {
  test('blocked_banner_stale_pty: real Next TUI keeps Blocked banner on failed Bash re-verify and clears it when Bash re-verify succeeds', async () => {
    const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'bbs-pty-'));
    const socketPath = join(root, 'c.sock');
    const authSecret = 'bbs-pty-secret-1';
    const flagFile = join(root, 'cause-resolved.flag');
    const probeCmd = `test -f '${flagFile}'`;
    try {
      writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
      // Launcher configures the isolated per-tab ingress socket before running the real bin/elanous.mjs entrypoint
      // without passing an *_AUTH env var through mockSeatPtySequence's credential guard.
      const launcher = join(root, 'tui-launch.mjs');
      writeFileSync(launcher, [
        `if (!process.argv.slice(2).includes('repl')) {`,
        `  process.env[${JSON.stringify(ENV_CEO_INGRESS_SOCKET)}] = ${JSON.stringify(socketPath)};`,
        `  process.env[${JSON.stringify(ENV_CEO_INGRESS_AUTH)}] = ${JSON.stringify(authSecret)};`,
        `}`,
        `await import(${JSON.stringify(BIN)});`,
      ].join('\n'));

      const sink = socketCeoSink({ socketPath, ws: 'HQ', pane: 'p-op', authSecret });
      let seq = 0;
      const sendInternalNotice = async (id: string, text: string): Promise<void> => {
        await waitForFile(socketPath, SOCKET_WAIT_MS);
        const frame: CeoIngressFrame = {
          op: 'ceo',
          v: CEO_INGRESS_PROTOCOL_VERSION,
          ws: 'HQ',
          seq: ++seq,
          at: Date.now(),
          event: { kind: 'ceo-message', source: 'telegram', sender: 'CEO-TG-1', threadId: 'tg-bbs', messageId: id, text },
        };
        await sink.send(frame);
      };

      let screenAfterBlock = '';
      let screenAfterFail = '';
      let screenAfterResolve = '';
      let sentFailProbe = false;
      let sentResolveProbe = false;

      const run = await mockSeatPtySequence({
        executable: process.execPath,
        args: [launcher, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
        root,
        rows: PTY_ROWS,
        cols: PTY_COLS,
        env: {
          ELANOUS_SESSION_ROOT: join(root, 'sessions'),
          ELANOUS_CONFIG_DIR: root,
          ELANOUS_STATE_DIR: root,
          ELANOUS_TEST_FAKE_LLM: '1',
          ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
          ELANOUS_TEST_FAKE_LLM_RESPONSE: 'BBS-DEFAULT-DONE',
          ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES: JSON.stringify([
            { when: 'BBS-BLOCK-TURN', text: 'BBS-BLOCKED-REPLY' },
            { when: 'BBS-REVERIFY-FAIL', text: 'BBS-FAIL-REPLY' },
            { when: 'BBS-REVERIFY-PASS', text: 'BBS-PASS-REPLY' },
          ]),
          ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify([
            {
              when: 'BBS-BLOCK-TURN',
              calls: [{ name: 'update_plan', args: { plan: [{ step: 'run shell health check', status: 'blocked', reason: 'RunShell verification failed' }] } }],
            },
            {
              when: 'BBS-REVERIFY-FAIL',
              calls: [{ name: 'Bash', args: { command: probeCmd } }],
            },
            {
              when: 'BBS-REVERIFY-PASS',
              calls: [{ name: 'Bash', args: { command: probeCmd } }],
            },
          ]),
        },
        ready: { label: 'boot', until: (screen) => /Ctrl\+Q (종료|quit)/.test(screen) },
        steps: [
          {
            label: 'turn1-blocked',
            text: 'BBS-BLOCK-TURN',
            timeoutMs: STEP_TIMEOUT_MS,
            until: (screen) => {
              screenAfterBlock = screen;
              return /Blocked: RunShell verification failed/.test(screen);
            },
          },
          {
            label: 'turn2-reverify-fail',
            timeoutMs: STEP_TIMEOUT_MS,
            until: (screen) => {
              if (!sentFailProbe) {
                sentFailProbe = true;
                void sendInternalNotice('m-fail', 'BBS-REVERIFY-FAIL');
              }
              screenAfterFail = screen;
              return screen.includes('BBS-FAIL-REPLY');
            },
          },
          {
            label: 'turn3-reverify-pass',
            timeoutMs: STEP_TIMEOUT_MS,
            until: (screen) => {
              if (!sentResolveProbe) {
                sentResolveProbe = true;
                void Bun.sleep(TURN_SETTLE_DELAY_MS).then(() => {
                  writeFileSync(flagFile, 'resolved\n');
                  return sendInternalNotice('m-pass', 'BBS-REVERIFY-PASS');
                });
              }
              screenAfterResolve = screen;
              return screen.includes('BBS-PASS-REPLY') && !/Blocked: RunShell verification failed/.test(screen);
            },
          },
        ],
      });

      expect(run.exitCode).toBe(0);
      // Turn 1: Blocked banner visible.
      expect(screenAfterBlock).toContain('⏸ Blocked: RunShell verification failed — a person is needed');
      // Turn 2 (failed Bash probe): Blocked banner MUST remain on screen.
      expect(screenAfterFail).toContain('⏸ Blocked: RunShell verification failed — a person is needed');
      // Turn 3 (flag resolved + succeeding Bash probe): stale Blocked banner MUST vanish.
      expect(screenAfterResolve).not.toContain('Blocked: RunShell verification failed');
      expect(screenAfterResolve).not.toContain('a person is needed');

      // Verify structured telemetry in real logs/logs.db.
      const dbPath = join(root, 'logs', 'logs.db');
      expect(existsSync(dbPath)).toBe(true);
      const db = new Database(dbPath, { readonly: true });
      try {
        const rows = db.query("SELECT event, data FROM logs WHERE category = 'tui.blocked-banner' ORDER BY id ASC")
          .all() as Array<{ event: string; data: string }>;
        const events = rows.map((row) => ({ event: row.event, data: JSON.parse(row.data) as Record<string, unknown> }));
        const shown = events.find((e) => e.event === 'shown');
        const failed = events.find((e) => e.event === 'reverify-failed');
        const cleared = events.find((e) => e.event === 'cleared');
        const applied = events.find((e) => e.event === 'unblocked-applied');
        expect(shown?.data.causeKey).toBe('tools:shell');
        expect(failed?.data).toMatchObject({ causeKey: 'tools:shell', reason: 'cause-reverify-failed', turnSucceeded: false, bannerKept: true });
        expect(cleared?.data).toMatchObject({ causeKey: 'tools:shell', resolution: 'same-cause-reverify-succeeded', turnSucceeded: true, bannerRemoved: true });
        expect(applied?.data).toMatchObject({ causeKey: 'tools:shell', bannerRemoved: true });
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, TEST_TIMEOUT_MS);
});
