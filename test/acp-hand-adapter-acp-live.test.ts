// HAND-ADAPTER-ACP real calls (내부 문서 `HAND-CONTRACT` §13 «grok·opencode 실호출 각 1회»).
// Opt-in: skipped unless ELN_HAND_LIVE=1. One trivial text-only turn per CLI through the
// same runner the fake server exercises. Login stays where the CLI keeps it (the real HOME,
// never copied or printed); the session cwd and TMPDIR are fresh temp dirs and every tool
// permission is refused, so the turn cannot touch files. ELN_HAND_LIVE_ONLY=grok|opencode
// narrows the run; ELN_HAND_LIVE_OUT=<file> appends the observed event kinds as JSON lines.
import { describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAcpHandTurn } from '../src/acp/acp-hand-runner';
import { ACP_BACKENDS, type AcpBackendSpec } from '../src/acp/backend-registry';

const LIVE = process.env.ELN_HAND_LIVE === '1';
const ONLY = process.env.ELN_HAND_LIVE_ONLY;

/** opencode has no ACP_BACKENDS row yet (HAND-REGISTRY-ONE owns registration); `opencode acp` is its stdio ACP mode. */
const OPENCODE_ACP: AcpBackendSpec = {
  id: 'opencode', label: 'opencode (acp · live smoke)', command: 'opencode', args: ['acp'],
  npmPackage: '', npmVersion: '', transport: 'acp', extraBinCandidates: ['~/.opencode/bin/opencode'],
};

const HANDS: Array<{ name: string; spec: AcpBackendSpec }> = [
  { name: 'grok', spec: ACP_BACKENDS.grok! },
  { name: 'opencode', spec: OPENCODE_ACP },
];

// 근거: 내부 문서 `HAND-CONTRACT` §1c — a real one-line turn; bounds a stuck CLI (ms).
const LIVE_TURN_MS = 180_000;

describe.skipIf(!LIVE)('ACP hand — real CLI, one trivial turn (ELN_HAND_LIVE=1)', () => {
  for (const hand of HANDS.filter((h) => !ONLY || h.name === ONLY)) {
    test(`${hand.name} answers one text-only turn`, async () => {
      const cwd = mkdtempSync(join(tmpdir(), `acp-live-${hand.name}-`));
      const tmp = mkdtempSync(join(tmpdir(), `acp-live-${hand.name}-tmp-`));
      const kinds: string[] = [];
      let terminal: Record<string, unknown> | undefined;
      const result = await runAcpHandTurn({
        spec: hand.spec, cwd, prompt: 'Reply with exactly the single word: pong. Do not use any tools.',
        env: { TMPDIR: tmp }, timeoutMs: LIVE_TURN_MS, handshakeTimeoutMs: LIVE_TURN_MS,
        permission: () => ({ decision: 'deny', reason: 'live smoke is text-only' }),
        emit: (kind, payload) => { kinds.push(kind); if (kind === 'turn.terminal') terminal = payload as Record<string, unknown>; },
      });
      const out = process.env.ELN_HAND_LIVE_OUT;
      if (out) {
        appendFileSync(out, `${JSON.stringify({
          hand: hand.name, ok: result.ok, protocolVersion: result.protocolVersion ?? null, stopReason: result.stopReason ?? null,
          failure: result.failure ? { class: result.failure.class } : null, text: result.text.slice(0, 80), kinds, usage: result.usage ?? null,
          context: result.context ?? null, durationMs: result.durationMs,
        })}\n`);
      }
      expect(result.failure).toBeUndefined();
      expect(result.ok).toBe(true);
      expect(kinds[0]).toBe('session.updated');
      expect(kinds.at(-1)).toBe('turn.terminal');
      expect(terminal).toMatchObject({ status: 'completed', disposition: 'reusable' });
      expect(result.text.trim().toLowerCase().replace(/[^a-z]/g, '')).toBe('pong');
    });
  }
});
