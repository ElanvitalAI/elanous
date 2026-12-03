import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createSession, appendMessage } from './index.js';
import { simCli } from '../ux-sim/in-process-cli.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const fiveSec = 5_000;

describe('SESSION-COMPACT-CLI-EXIT (process exits within 5s after compaction)', () => {
  test('real subprocess calling compactSessionHistory with default 45s provider timeout exits naturally within 5s', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'compact-exit-proc-'));
    const sessionsDir = join(stateDir, 'sessions');
    try {
      const session = createSession({ source: 'tui', model: 'test', title: 'exit-probe' }, sessionsDir);
      for (let i = 0; i < 6; i++) {
        appendMessage(session.id, { role: 'user', content: `user turn ${i}: ${'x'.repeat(200)}`, ts: `2026-12-02T00:00:0${i}Z` }, sessionsDir);
        appendMessage(session.id, { role: 'assistant', content: `assistant turn ${i}: ${'y'.repeat(200)}`, ts: `2026-12-02T00:00:1${i}Z` }, sessionsDir);
      }

      const script = [
        `import { compactSessionHistory, releaseCompactSessionHandles } from ${JSON.stringify(resolve(REPO_ROOT, 'src/session/compact-session.ts'))};`,
        `import { getDefaultCompactProvider } from ${JSON.stringify(resolve(REPO_ROOT, 'src/compact/provider.ts'))};`,
        `import { CHAT_DEFAULTS } from ${JSON.stringify(resolve(REPO_ROOT, 'src/user-config/chat.ts'))};`,
        `const provider = getDefaultCompactProvider({ stream: async () => 'Summary of earlier turns.' });`,
        `const result = await compactSessionHistory(${JSON.stringify(session.id)}, {`,
        `  root: ${JSON.stringify(sessionsDir)},`,
        `  config: { ...CHAT_DEFAULTS.autoCompact, preserveLastN: 2 },`,
        `  force: true,`,
        `  provider,`,
        `  modelId: 'test-model',`,
        `});`,
        `releaseCompactSessionHandles();`,
        `console.log(JSON.stringify({ fired: result.fired, before: result.before, after: result.after }));`,
      ].join('\n');

      const fifteenSec = 15_000;
      const startedAt = Date.now();
      const child = spawnSync('bun', ['-e', script], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, ELANOUS_STATE_DIR: stateDir, ELANOUS_DEBUG_LEVEL: 'off' },
        timeout: fifteenSec,
      });
      const elapsedMs = Date.now() - startedAt;

      expect(child.error).toBeUndefined();
      expect(child.signal).toBeNull();
      expect(child.status).toBe(0);
      expect(elapsedMs).toBeLessThan(fiveSec);
      const parsed = JSON.parse((child.stdout ?? '').trim().split('\n').pop() ?? '{}') as { fired?: boolean };
      expect(parsed.fired).toBe(true);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test('real `bin/elanous.mjs session compact --force` CLI subprocess via simCli(spawn) exits cleanly within 5s', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'compact-exit-cli-'));
    const sessionsDir = join(stateDir, 'sessions');
    try {
      const session = createSession({ source: 'tui', model: 'test', title: 'cli-exit-probe' }, sessionsDir);
      appendMessage(session.id, { role: 'user', content: 'hello', ts: '2026-12-02T00:00:00Z' }, sessionsDir);

      const startedAt = Date.now();
      const result = await simCli(['session', 'compact', '--force', session.id], {
        mode: 'spawn',
        stateRoot: stateDir,
        allowPaths: [['session', 'compact']],
        env: { ELANOUS_DEBUG_LEVEL: 'off' },
      });
      const elapsedMs = Date.now() - startedAt;

      expect(result.exitCode).toBe(0);
      expect(elapsedMs).toBeLessThan(fiveSec);
      expect(result.stdout).toContain(`Compact ${session.id}`);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});
