// E4 sim verifier for LOOP-VOICE-CLAUDE-PROVIDER (0.4.3 P1 · #41273 follow-up):
// Proves that when the super-grade OpenRouter neon step fails synthetically, roleLlm invokes
// claude-acp (opus) through liveRoleLlmDeps + shared runAcpHandTurn with read-only permissions
// and isolated temp cwd, and fails closed when the binary is absent, model is rejected, or turn fails.
import { beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpHandTurnOpts } from '../acp/acp-hand-runner.js';
import { DEFAULT_LLM } from '../kit/resource-facts/defaults.js';
import { liveRoleLlmDeps, resetExhaustedVoiceProviders, roleLlm, type RoleLlmDeps } from './role-llm.js';
import {
  createClaudeAcpVoiceProvider,
  isClaudeAcpVoiceProvider,
  isClaudeAcpVoiceProviderName,
} from './voice-claude-acp.js';

describe('LOOP-VOICE-CLAUDE-PROVIDER E4 sim', () => {
  beforeEach(() => {
    resetExhaustedVoiceProviders();
  });

  test('super-grade synthetic neon failure falls through to claude-acp (opus) via liveRoleLlmDeps and returns opus response', async () => {
    const claudeRoute = DEFAULT_LLM.routes['claude-acp']!;
    expect(claudeRoute.provider).toBe('claude');
    expect(claudeRoute.model).toBe('opus');

    const seenTurnOpts: AcpHandTurnOpts[] = [];
    const createdCwds: string[] = [];
    const acpDeps = {
      binaryExists: () => true,
      tempDir: () => {
        const dir = mkdtempSync(join(tmpdir(), 'voice-claude-acp-sim-'));
        createdCwds.push(dir);
        return dir;
      },
      runTurn: async (turnOpts: AcpHandTurnOpts) => {
        seenTurnOpts.push(turnOpts);
        // Verify permission gate denies non-read tools and allows read-only tools.
        expect(turnOpts.permission?.({ kind: 'write', title: 'edit file' }).decision).toBe('deny');
        expect(turnOpts.permission?.({ kind: 'execute', title: 'run bash' }).decision).toBe('deny');
        expect(turnOpts.permission?.({ kind: 'read', title: 'read note' }).decision).toBe('allow');
        return {
          ok: true,
          text: 'OPUS_VOICE_REPLY: super-grade fallback verified',
          sessionId: 'acp-sess-opus-1',
          stopReason: 'end_turn',
          pickedModel: 'opus',
          allowed: 1,
          denied: 2,
          durationMs: 42,
        };
      },
    };

    const live = liveRoleLlmDeps(acpDeps);
    const streamCalls: string[] = [];
    const deps: RoleLlmDeps = {
      resolve: () => ({ provider: 'openrouter', model: 'google/gemini-4-neon' }),
      fallbacks: () => [{ provider: claudeRoute.provider, model: claudeRoute.model }],
      provider: (name, model) => {
        if (name === 'openrouter') return { name, model, available: () => true };
        return live.provider(name, model);
      },
      stream: async (messages, opts) => {
        streamCalls.push(`${String(opts.model)}`);
        if (!isClaudeAcpVoiceProvider(opts.provider)) {
          throw new Error('synthetic neon 503: upstream unavailable');
        }
        return live.stream(messages, opts);
      },
    };

    const llm = roleLlm('coordinator', { site: 'loop-agent:guardian', timeoutMs: 30_000 }, deps);
    expect(llm).not.toBeNull();
    const res = await llm!.complete('You are Guardian.', 'Summarize current lane status in one sentence.');

    expect(streamCalls).toEqual(['google/gemini-4-neon', 'opus']);
    expect(res).toEqual({
      text: 'OPUS_VOICE_REPLY: super-grade fallback verified',
      model: 'claude/opus',
    });
    expect(seenTurnOpts).toHaveLength(1);
    expect(seenTurnOpts[0]!.spec.command).toBe('claude-agent-acp');
    expect(seenTurnOpts[0]!.model).toBe('opus');
    expect(seenTurnOpts[0]!.timeoutMs).toBe(30_000);
    expect(seenTurnOpts[0]!.prompt).toContain('[system]\nYou are Guardian.');
    expect(seenTurnOpts[0]!.prompt).toContain('Summarize current lane status in one sentence.');
    // Isolated temp cwd must be removed after the turn completes.
    expect(createdCwds).toHaveLength(1);
    expect(existsSync(createdCwds[0]!)).toBe(false);

    // Subsequent turn skips the exhausted neon step and goes straight to claude/opus.
    const res2 = await llm!.complete('You are Guardian.', 'Second check.');
    expect(res2.model).toBe('claude/opus');
    expect(streamCalls).toEqual(['google/gemini-4-neon', 'opus', 'opus']);
  });

  test('accepts both claude and claude-acp provider aliases and returns null fail-closed when binary is missing', () => {
    expect(isClaudeAcpVoiceProviderName('claude')).toBe(true);
    expect(isClaudeAcpVoiceProviderName('claude-acp')).toBe(true);
    expect(isClaudeAcpVoiceProviderName('CLAUDE-ACP')).toBe(true);
    expect(isClaudeAcpVoiceProviderName('openrouter')).toBe(false);

    const present = createClaudeAcpVoiceProvider('opus', { binaryExists: () => true });
    expect(isClaudeAcpVoiceProvider(present)).toBe(true);
    expect(present?.model).toBe('opus');

    const missing = createClaudeAcpVoiceProvider('opus', { binaryExists: () => false });
    expect(missing).toBeNull();

    const emptyModel = createClaudeAcpVoiceProvider('   ', { binaryExists: () => true });
    expect(emptyModel).toBeNull();
  });

  test('fails closed when session offers no matching opus model or turn refuses, and cleans up temp cwd', async () => {
    const createdCwds: string[] = [];
    const live = liveRoleLlmDeps({
      binaryExists: () => true,
      tempDir: () => {
        const dir = mkdtempSync(join(tmpdir(), 'voice-claude-acp-fail-'));
        createdCwds.push(dir);
        return dir;
      },
      runTurn: async () => ({
        ok: true,
        text: 'wrong-model-answer',
        pickedModel: null,
        stopReason: 'end_turn',
        allowed: 0,
        denied: 0,
        durationMs: 10,
      }),
    });

    const deps: RoleLlmDeps = {
      resolve: () => ({ provider: 'claude-acp', model: 'opus' }),
      fallbacks: () => [{ provider: 'fallback-api', model: 'backup-model' }],
      provider: (name, model) => (name === 'fallback-api' ? { name, model } : live.provider(name, model)),
      stream: async (messages, opts) => {
        if (isClaudeAcpVoiceProvider(opts.provider)) return live.stream(messages, opts);
        return 'FALLBACK_OK';
      },
    };

    const llm = roleLlm('coordinator', { site: 'loop-agent:judge-butler' }, deps)!;
    const res = await llm.complete('S', 'U');
    expect(res).toEqual({ text: 'FALLBACK_OK', model: 'fallback-api/backup-model' });
    expect(createdCwds).toHaveLength(1);
    expect(existsSync(createdCwds[0]!)).toBe(false);
  });
});
