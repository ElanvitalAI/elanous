import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockSeatPtySequence } from '../ux-sim/mock-seat-pty-sequence.js';

test('next TUI paints the first chunk while the response is still streaming', async () => {
  const root = mkdtempSync(join(tmpdir(), 'next-stream-frame-'));
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    let firstElapsedSeconds = -1;
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [join(import.meta.dir, '..', '..', 'bin', 'elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 24, cols: 80,
      env: {
        ELANOUS_SESSION_ROOT: join(root, 'sessions'),
        ELANOUS_NEXT_TUI_COMPACT_HEIGHT: '20',
        ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_SCRIPT: 'stall:STREAM-FIRST-CHUNK waiting',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: 'NEVER-FINAL',
      },
      ready: { label: 'boot', until: (screen) => screen.includes('Enter send') && screen.includes('❯ '), timeoutMs: 15_000 }, // 출처: #37153 live PTY readiness bound — fake-provider screen boot fail-fast budget.
      steps: [{ label: 'first chunk while busy', text: '이 폴더에서 콘서트 티케팅 시스템을 만들어줘. 프론트엔드, 백엔드 시스템을 설계하고 실제 배포해줘', until: (s) => {
        const elapsed = /\((\d+)s • esc to interrupt\) · ↓~7/u.exec(s);
        if (!elapsed || !s.includes('STREAM-FIRST-CHUNK') || s.includes('NEVER-FINAL')) return false;
        firstElapsedSeconds = Number(elapsed[1]);
        return true;
      }, timeoutMs: 15_000 }, // 출처: #37153 live PTY step bound — first streaming frame on the fake provider.
      { label: 'elapsed advances without inventing more tokens', until: (s) => {
        const elapsed = /\((\d+)s • esc to interrupt\) · ↓~7/u.exec(s);
        return Boolean(elapsed && Number(elapsed[1]) > firstElapsedSeconds);
      }, timeoutMs: 15_000 }], // 출처: #37153 live PTY step bound — elapsed screen frame must advance.
    });
    const stream = run.frames[1]?.screen ?? '';
    expect(stream).toContain('STREAM-FIRST-CHUNK');
    expect(stream).toMatch(/\(\d+s • esc to interrupt\) · ↓~7/u);
    expect(stream).not.toContain('NEVER-FINAL');
    expect(run.frames[2]?.screen).toMatch(/\(\d+s • esc to interrupt\) · ↓~7/u);
    expect(run.exitCode).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
