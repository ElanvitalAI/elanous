import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mockSeatPtySequence } from './mock-seat-pty-sequence.js';

interface PaintReceipt {
  readonly entry: string;
  readonly echoMs: number;
  readonly fullClears: number;
  readonly bytes: number;
  readonly syncBegins: number;
  readonly cursorHides: number;
  readonly markdownBoldRendered: boolean;
  readonly exitCode: number | null;
  readonly binarySha256: string;
  readonly entrySha256: string | null;
}

test('next TUI echoes a sent question before the delayed model and paints streaming frames without full clears', async () => {
  // #43475: isolated CLI launches force fake; drive the shipped chunked provider instead of an unreachable SSE server.
  const response = 'STREAM-POLISH-ANSWER\n\n**STREAM-MARKDOWN-BOLD**\n\n' + '단어 하나 둘 셋 넷 다섯. '.repeat(24);
  const currentEntry = resolve(import.meta.dir, '..', '..', 'bin', 'elanous.mjs');
  const baselineEntry = process.env.ELANOUS_STREAM_POLISH_BASE_ENTRY?.trim();
  const run = async (entry: string, label: 'baseline' | 'current'): Promise<PaintReceipt> => {
    const root = mkdtempSync(join(tmpdir(), 'stream-polish-pty-'));
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'config.json'), JSON.stringify({
      onboarding: { completed: true }, errorReports: { enabled: false },
    }));
    let submittedAt: number | null = null;
    let echoAt: number | null = null;
    let raw = '';
    try {
      const receipt = await mockSeatPtySequence({
        executable: process.execPath,
        args: [entry, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
        root, rows: 36, cols: 120,
        env: { ELANOUS_CONFIG_DIR: root, ELANOUS_STATE_DIR: root,
          ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
          ELANOUS_TEST_FAKE_LLM_RESPONSE: response,
          // Source: STREAM-UX-DIAG delayed stream: 400 ms TTFT, five-character chunks at 50 characters/s.
          ELANOUS_TEST_FAKE_LLM_DELAY_MS: '400', ELANOUS_TEST_FAKE_LLM_DELAY_WHEN: 'STREAM-POLISH-ECHO',
          ELANOUS_TEST_FAKE_LLM_CHUNK_SIZE: '5', ELANOUS_TEST_FAKE_LLM_CHUNK_DELAY_MS: '100',
        },
        ready: { label: 'boot', until: 'Ctrl+Q quit' },
        steps: [{
          // Source: seat-state/OP/evidence/20261110/STREAM-UX-DIAG.md streaming PTY turn timeout.
          label: 'stream', text: 'STREAM-POLISH-ECHO 질문', timeoutMs: 30_000, // Source: 내부 문서 `next-tui-stream-polish-1`
          until: (screen) => screen.includes('STREAM-POLISH-ANSWER') && screen.includes('Turn done'),
        }],
        onStepInput: (_label, atMs) => { submittedAt = atMs; },
        onOutput: (chunk, atMs) => {
          if (submittedAt === null) return;
          raw += chunk;
          // 11-23 next TUI: the submit clears the composer and the question is echoed as the transcript user row
          // «> STREAM-POLISH-ECHO …» (bold «>» between SGR codes), so match on the SGR-stripped stream.
          if (echoAt === null && raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').includes('❯ STREAM-POLISH-ECHO')) echoAt = atMs;
        },
      });
      expect(receipt.exitCode).toBe(0);
      expect(echoAt).not.toBeNull();
      const rawOut = process.env.ELANOUS_STREAM_POLISH_RAW_OUT?.trim();
      if (rawOut) {
        mkdirSync(resolve(rawOut), { recursive: true });
        writeFileSync(join(resolve(rawOut), `${label}.bin`), raw);
      }
      return {
        entry,
        echoMs: echoAt! - submittedAt!,
        fullClears: raw.match(/\x1b\[2J/g)?.length ?? 0,
        bytes: Buffer.byteLength(raw),
        syncBegins: raw.match(/\x1b\[\?2026h/g)?.length ?? 0,
        cursorHides: raw.match(/\x1b\[\?25l/g)?.length ?? 0,
        markdownBoldRendered: /\x1b\[1mSTREAM-MARKDOWN-BOLD\x1b\[22m/.test(raw),
        exitCode: receipt.exitCode,
        binarySha256: receipt.binarySha256,
        entrySha256: receipt.entrySha256,
      };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  {
    const baseline = baselineEntry ? await run(resolve(baselineEntry), 'baseline') : null;
    const current = await run(currentEntry, 'current');
    // Source: seat-state/OP/evidence/20261110/STREAM-UX-DIAG.md, OP's 100 ms echo target.
    expect(current.echoMs).toBeLessThanOrEqual(100); // Source: 내부 문서 `next-tui-stream-polish-1`
    expect(current.fullClears).toBe(0);
    expect(current.syncBegins).toBeGreaterThan(0); // Source: 내부 문서 `next-tui-stream-polish-1`
    expect(current.cursorHides).toBeGreaterThan(0); // Source: 내부 문서 `next-tui-stream-polish-1`
    // Source: NEXT-TUI-STREAM-MARKDOWN-LIVE — the production PTY must render the in-flight preview, not only saved history.
    expect(current.markdownBoldRendered).toBe(true);
    if (baseline) {
      expect(baseline.fullClears).toBeGreaterThan(current.fullClears);
      expect(baseline.bytes).toBeGreaterThan(current.bytes);
    }
    const out = process.env.ELANOUS_STREAM_POLISH_RECEIPT_OUT?.trim();
    if (out) writeFileSync(resolve(out), JSON.stringify({ baseline, current }, null, 2) + '\n');
    console.log('next TUI stream polish PTY:', JSON.stringify({ baseline, current }));
  }
}, 120_000);
