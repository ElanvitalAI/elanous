import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { isTypingTurnActive, typingVerdict } from './eln-tui-typing-latency.js';
import { bunSpawnPty } from '../../../pty-shell/bun-native-pty.js';

test('failure verdict is stable for different measurements of the same failed criteria', () => {
  const verdict = (p95: number) => typingVerdict({ stalls: true, latency: p95 < 50, history: false });
  expect(JSON.stringify(verdict(51))).toBe(JSON.stringify(verdict(380)));
  expect(verdict(51)).toEqual({ ok: false, diff: '["history","latency"]', reason: 'typing latency requirements not met' });
  expect(typingVerdict({ latency: true, history: true })).toEqual({ ok: true });
});

test('an exited PTY cannot pass with a stale active-turn screen after its last echo', async () => {
  const pty = bunSpawnPty(process.execPath, ['-e', "process.stdout.write('esc to interrupt\\n❯ x')"], {});
  let screen = '';
  pty.onData(data => { screen += data; });
  await new Promise<void>(resolve => pty.onExit(() => resolve()));
  expect(screen).toContain('❯ x');
  expect(screen).toContain('esc to interrupt');
  expect(isTypingTurnActive(pty.pid, true, screen)).toBe(false);
  expect(isTypingTurnActive(pty.pid, false, screen)).toBe(false);
  expect(isTypingTurnActive(process.pid, false, screen)).toBe(true);
  expect(isTypingTurnActive(process.pid, false, '❯ x')).toBe(false);
});

test('OP-size tool-heavy TUI turn and same-seed replay meet the typing latency scene', async () => {
  const tempBase = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  const root = mkdtempSync(join(tempBase, 'sim-typing-latency-'));
  let passed = false;
  try {
    const options = { worldId: 'ops', seed: 1, engine: 'legacy' as const, only: 'ELN-TUI-TYPING-LATENCY', stateRoot: root, expectBaseFile: null, isolate: 'inline' as const };
    const result = await runSimWorlds({ ...options, runId: 'record' });
    const replay = await runSimWorlds({ ...options, runId: 'replay', replayOf: 'record' });
    writeFileSync(join(root, 'replay-mismatches.json'), JSON.stringify(replay.replay?.mismatches ?? null, null, 2));
    expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([['ELN-TUI-TYPING-LATENCY', 'pass']]);
    expect(replay.replay?.mismatches).toEqual([]);
    expect(replay.ok).toBe(true);
    const evidence = JSON.parse(readFileSync(join(root, 'sim-world', 'record', '.universe', 'ELN-TUI-TYPING-LATENCY', 'typing-diagnostics.json'), 'utf8'));
    expect(evidence.samples).toHaveLength(62);
    // 출처: #43077 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    expect(evidence.p95).toBeLessThan(50);
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error(`typing failure artifacts: ${root}`);
  }
}, 120_000);
