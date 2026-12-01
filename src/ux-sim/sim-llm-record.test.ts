// SIM-LLM-RECORD (0.4.9 P1):
// Verifies:
//   1. Record 1x against an upstream provider -> Replay 10x from disk with byte-identical output,
//      0 upstream provider calls, and 0 tokens spent on every replay.
//   2. Prompt or option drift triggers a structured `prompt-mismatch` warning (callback + receipt)
//      with expected/actual keys and never fabricates an output.
//   3. Unrecorded node triggers `cassette-miss` (distinguished from `prompt-mismatch`); expired
//      cassette triggers `cassette-expired` fail-closed.
//   4. 0600 file permissions and zero raw prompt leakage into the cassette index.
//   5. CLI `sim llm inspect <cassette>` reports summary JSON and fails closed on missing files.

import { afterEach, describe, expect, test } from 'bun:test';
import { lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import type { LLMMessage, LLMProvider, LLMStreamEvent } from '../llm.js';
import { registerSimCommands } from '../cli/sim-cli.js';
import {
  cassetteIndexPath,
  inspectLlmCassette,
  recordLlmCassette,
  replayLlmCassette,
  type SimLlmWarning,
} from './sim-llm-record.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const FIXED_BASE_MS = 1_800_000_000_000;

function makeCountingProvider(replies: Record<string, readonly LLMStreamEvent[]>) {
  let upstreamCalls = 0;
  const provider: LLMProvider = {
    name: 'mock-real-upstream',
    defaultModel: 'mock-model-v1',
    available: () => true,
    async *chat(messages) {
      for await (const ev of this.streamChat!(messages)) {
        if (ev.type === 'text') yield ev.delta;
      }
    },
    async *streamChat(messages) {
      upstreamCalls += 1;
      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      const prompt = typeof lastUser?.content === 'string' ? lastUser.content : '';
      const stream = replies[prompt] ?? [{ type: 'text', delta: `reply:${prompt}` } as LLMStreamEvent];
      for (const ev of stream) yield ev;
    },
  };
  return { provider, calls: () => upstreamCalls };
}

describe('SIM-LLM-RECORD (0.4.9 P1): record 1x -> replay 10x byte-identical, 0 tokens, prompt-mismatch warning', () => {
  test('records 1x and replays 10x byte-identically with 0 provider calls and 0 tokens spent', async () => {
    const dir = makeTempDir('sim-llm-record-');
    const cassettePath = join(dir, 'triage-cassette.json');
    const fixedClock = () => new Date(FIXED_BASE_MS);

    const promptA = 'Diagnose stale lock in night-train world';
    const promptB = 'Summarize recovery plan as JSON';
    const mock = makeCountingProvider({
      [promptA]: [
        { type: 'text', delta: '{"verdict":"ready",' },
        { type: 'text', delta: '"action":"clear-stale-lock"}' },
        { type: 'done', usage: { inputTokens: 180, outputTokens: 60 } } as unknown as LLMStreamEvent,
      ],
      [promptB]: [
        { type: 'text', delta: 'Recovery verified.' },
        { type: 'done', usage: { inputTokens: 120, outputTokens: 40 } } as unknown as LLMStreamEvent,
      ],
    });

    const calls = [
      { nodeId: 'triage', messages: [{ role: 'user', content: promptA }] as LLMMessage[], opts: { model: 'mock-model-v1', temperature: 0 } },
      { nodeId: 'summary', messages: [{ role: 'user', content: promptB }] as LLMMessage[], opts: { model: 'mock-model-v1', temperature: 0 } },
    ];

    const recorded = await recordLlmCassette({
      cassettePath,
      provider: mock.provider,
      calls,
      wallNow: fixedClock,
    });
    expect(recorded.ok).toBe(true);
    expect(recorded.providerCalls).toBe(2);
    expect(recorded.tokensSpent).toBe(400);
    expect(mock.calls()).toBe(2);

    // Index file is 0600 and contains zero raw prompt strings.
    const idxPath = cassetteIndexPath(cassettePath);
    expect(lstatSync(idxPath).mode & 0o777).toBe(0o600);
    const rawIdx = readFileSync(idxPath, 'utf8');
    expect(rawIdx.includes(promptA)).toBe(false);
    expect(rawIdx.includes(promptB)).toBe(false);

    // Replay 10 consecutive times from disk: byte-identical output, 0 upstream calls, 0 tokens.
    const bundleHashes: string[] = [];
    const firstOutputs: string[] = [];
    for (let i = 0; i < 10; i++) {
      const replayed = await replayLlmCassette({
        cassettePath,
        calls,
        wallNow: fixedClock,
      });
      expect(replayed.ok).toBe(true);
      expect(replayed.warnings).toEqual([]);
      expect(replayed.providerCalls).toBe(0);
      expect(replayed.tokensSpent).toBe(0);
      expect(replayed.results.map((r) => r.text)).toEqual([
        '{"verdict":"ready","action":"clear-stale-lock"}',
        'Recovery verified.',
      ]);
      expect(replayed.results.map((r) => r.eventsJson)).toEqual(recorded.results.map((r) => r.eventsJson));
      bundleHashes.push(replayed.bundleSha256);
      firstOutputs.push(replayed.results[0]!.eventsJson);
    }

    expect(bundleHashes).toHaveLength(10);
    expect(new Set(bundleHashes).size).toBe(1);
    expect(new Set(firstOutputs).size).toBe(1);
    // Upstream provider was never touched during any of the 10 replays.
    expect(mock.calls()).toBe(2);
  });

  test('emits structured prompt-mismatch warning when prompt or options change, and cassette-miss for unrecorded nodes', async () => {
    const dir = makeTempDir('sim-llm-mismatch-');
    const cassettePath = join(dir, 'mismatch-cassette.json');
    const fixedClock = () => new Date(FIXED_BASE_MS);

    const mock = makeCountingProvider({
      'Original triage prompt': [{ type: 'text', delta: 'original-answer' }],
    });

    await recordLlmCassette({
      cassettePath,
      provider: mock.provider,
      calls: [{ nodeId: 'triage', messages: [{ role: 'user', content: 'Original triage prompt' }], opts: { model: 'mock-model-v1' } }],
      wallNow: fixedClock,
    });

    // 1. Prompt text changed -> prompt-mismatch warning.
    const seenWarnings: SimLlmWarning[] = [];
    const promptChanged = await replayLlmCassette({
      cassettePath,
      calls: [{ nodeId: 'triage', messages: [{ role: 'user', content: 'Modified triage prompt' }], opts: { model: 'mock-model-v1' } }],
      wallNow: fixedClock,
      onWarning: (w) => seenWarnings.push(w),
    });
    expect(promptChanged.ok).toBe(false);
    expect(promptChanged.tokensSpent).toBe(0);
    expect(promptChanged.providerCalls).toBe(0);
    expect(promptChanged.warnings).toHaveLength(1);
    expect(promptChanged.warnings[0]!.code).toBe('prompt-mismatch');
    expect(promptChanged.warnings[0]!.nodeId).toBe('triage');
    expect(promptChanged.warnings[0]!.expectedKeys).toHaveLength(1);
    expect(promptChanged.warnings[0]!.message).toContain('prompt mismatch');
    expect(seenWarnings).toEqual([...promptChanged.warnings]);

    // 2. Model option changed -> prompt-mismatch warning.
    const optChanged = await replayLlmCassette({
      cassettePath,
      calls: [{ nodeId: 'triage', messages: [{ role: 'user', content: 'Original triage prompt' }], opts: { model: 'mock-model-v2' } }],
      wallNow: fixedClock,
    });
    expect(optChanged.ok).toBe(false);
    expect(optChanged.warnings[0]!.code).toBe('prompt-mismatch');

    // 3. Completely unrecorded node -> cassette-miss warning.
    const unrecorded = await replayLlmCassette({
      cassettePath,
      calls: [{ nodeId: 'never-recorded', messages: [{ role: 'user', content: 'Hello' }] }],
      wallNow: fixedClock,
    });
    expect(unrecorded.ok).toBe(false);
    expect(unrecorded.warnings[0]!.code).toBe('cassette-miss');

    // 4. Expired cassette -> cassette-expired warning (fail closed).
    const ttlMs = 60_000;
    const expiredPath = join(dir, 'expired-cassette.json');
    await recordLlmCassette({
      cassettePath: expiredPath,
      provider: mock.provider,
      calls: [{ nodeId: 'triage', messages: [{ role: 'user', content: 'Original triage prompt' }] }],
      wallNow: fixedClock,
      recordingTtlMs: ttlMs,
    });
    const afterExpiry = await replayLlmCassette({
      cassettePath: expiredPath,
      calls: [{ nodeId: 'triage', messages: [{ role: 'user', content: 'Original triage prompt' }] }],
      wallNow: () => new Date(FIXED_BASE_MS + ttlMs + 1000),
    });
    expect(afterExpiry.ok).toBe(false);
    expect(afterExpiry.warnings[0]!.code).toBe('cassette-expired');
  });

  test('CLI sim llm inspect prints cassette summary JSON and fails closed on missing file', async () => {
    const dir = makeTempDir('sim-llm-cli-');
    const cassettePath = join(dir, 'cli-cassette.json');
    const mock = makeCountingProvider({ 'ping': [{ type: 'text', delta: 'pong' }] });
    await recordLlmCassette({
      cassettePath,
      provider: mock.provider,
      calls: [{ nodeId: 'ping-node', messages: [{ role: 'user', content: 'ping' }] }],
      wallNow: () => new Date(FIXED_BASE_MS),
    });

    expect(inspectLlmCassette(cassettePath)).toEqual({
      exists: true,
      cassettePath,
      totalRecordings: 1,
      nodes: { 'ping-node': 1 },
    });

    const output: string[] = [];
    const errors: string[] = [];
    const oldLog = console.log;
    const oldErr = console.error;
    const prevCode = process.exitCode;
    console.log = (...args: unknown[]) => output.push(args.join(' '));
    console.error = (...args: unknown[]) => errors.push(args.join(' '));
    try {
      const program = new Command();
      program.exitOverride();
      registerSimCommands(program);
      process.exitCode = 0;
      await program.parseAsync(['sim', 'llm', 'inspect', cassettePath], { from: 'user' });
      expect(process.exitCode).toBe(0);
      expect(JSON.parse(output.at(-1)!)).toMatchObject({ exists: true, totalRecordings: 1, nodes: { 'ping-node': 1 } });

      process.exitCode = 0;
      await program.parseAsync(['sim', 'llm', 'inspect', join(dir, 'does-not-exist.json')], { from: 'user' });
      expect(process.exitCode).toBe(2);
      expect(errors.at(-1)).toContain('cassette not found');
    } finally {
      console.log = oldLog;
      console.error = oldErr;
      process.exitCode = prevCode ?? 0;
    }
  });
});
