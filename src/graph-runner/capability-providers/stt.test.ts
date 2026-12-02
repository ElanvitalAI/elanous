import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  dispatchGraphCapability,
  dispatchGraphContract,
} from '../capabilities.js';
import type { InProcessHandlerContext } from '../in-process-registry.js';
import type { STTOpts, STTProvider, STTProviderId, STTResult } from '../../voice/stt-provider.js';
import {
  STT_TRANSCRIBE_CONTRACT_ID,
  createSttCapabilityProviders,
  createSttCapabilityRegistry,
  loadSttCapabilityPolicy,
  parseSttCapabilityPolicy,
} from './stt.js';

function makeStubStt(
  id: STTProviderId,
  fn: (audio: Buffer, opts?: STTOpts) => Promise<STTResult>,
): STTProvider {
  return {
    id,
    transcribeBatch: fn,
  };
}

function makeCtx(nodeInput: unknown): InProcessHandlerContext {
  return {
    graphId: 'stt-test-graph',
    runId: 'run-stt-test',
    nodeId: 'stt-step',
    input: {},
    nodeInput,
    graphInput: {},
    outputs: {},
  };
}

describe('CAP-PROVIDER-STT (stt.transcribe@1)', () => {
  test('loads declarative policy from graphs/policies/cap-provider-stt.yaml and rejects invalid policy shapes', () => {
    const policy = loadSttCapabilityPolicy();
    expect(policy.contractId).toBe(STT_TRANSCRIBE_CONTRACT_ID);
    expect(policy.providerId).toBe('stt-transcribe');
    expect(Number.isInteger(policy.maxPayloadBytes)).toBe(true);
    expect(policy.allowedMimeTypes).toContain('audio/pcm');
    expect(policy.allowedMimeTypes).toContain('audio/wav');

    expect(() => parseSttCapabilityPolicy(null)).toThrow();
    expect(() =>
      parseSttCapabilityPolicy({
        version: 1,
        contract_id: 'stt.transcribe@1',
        provider_id: 'stt-transcribe',
        tier: 'byok',
        max_payload_bytes: policy.maxPayloadBytes,
        max_prompt_chars: policy.maxPromptChars,
        min_temperature: policy.maxTemperature + 1,
        max_temperature: policy.minTemperature,
        allowed_mime_types: ['audio/pcm'],
        default_mime_type: 'audio/pcm',
      }),
    ).toThrow();
  });

  test('dispatches stt.transcribe@1 via GraphCapabilityRegistry with base64 audio and deterministic sha256 attribution', async () => {
    const pcm = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06]);
    const expectedSha = createHash('sha256').update(pcm).digest('hex');

    const graphRegistry = createSttCapabilityRegistry({
      provider: makeStubStt('openai-whisper', async (_audio, opts) => ({
        text: `transcribed(${opts?.language ?? 'auto'})`,
        language: opts?.language ?? 'ko',
        durationMs: 1200,
      })),
    });

    const res = await dispatchGraphContract(
      STT_TRANSCRIBE_CONTRACT_ID,
      makeCtx({
        base64: pcm.toString('base64'),
        mimeType: 'audio/wav',
        language: 'ko',
        temperature: 0,
      }),
      graphRegistry,
    );

    expect(res.ok).toBe(true);
    expect(res.outcome).toBe('done');
    expect(res.result).toEqual({
      text: 'transcribed(ko)',
      language: 'ko',
      durationMs: 1200,
      provider: 'openai-whisper',
      mimeType: 'audio/wav',
      bytes: pcm.byteLength,
      sha256: expectedSha,
    });
    expect(res.evidence).toMatchObject({
      provider: 'openai-whisper',
      mimeType: 'audio/wav',
      bytes: pcm.byteLength,
      sha256: expectedSha,
      attempts: 1,
    });
  });

  test('supports legacy capability dispatch via createSttCapabilityProviders', async () => {
    const pcm = Buffer.from([0x10, 0x20, 0x30, 0x40]);
    const legacy = createSttCapabilityProviders({
      provider: makeStubStt('whisper-cpp', async () => ({
        text: 'hello local stt',
        language: 'en',
      })),
    });

    const res = await dispatchGraphCapability(
      'stt',
      makeCtx({ bytes: pcm, mimeType: 'audio/pcm' }),
      legacy,
    );

    expect(res.ok).toBe(true);
    expect((res.result as Record<string, unknown>).text).toBe('hello local stt');
    expect((res.result as Record<string, unknown>).provider).toBe('whisper-cpp');
  });

  test('falls back across ordered STT providers when primary throws', async () => {
    const pcm = Buffer.from([0x0a, 0x0b, 0x0c, 0x0d]);
    const graphRegistry = createSttCapabilityRegistry({
      providers: [
        makeStubStt('openai-whisper', async () => {
          throw new Error('rate limit');
        }),
        makeStubStt('elevenlabs-scribe', async () => ({
          text: 'fallback transcript',
          language: 'en',
          durationMs: 850,
        })),
      ],
    });

    const res = await dispatchGraphContract(
      STT_TRANSCRIBE_CONTRACT_ID,
      makeCtx({ bytes: pcm, mimeType: 'audio/pcm' }),
      graphRegistry,
    );

    expect(res.ok).toBe(true);
    expect((res.result as Record<string, unknown>).provider).toBe('elevenlabs-scribe');
    expect((res.evidence as Record<string, unknown>).attempts).toBe(2);
  });

  test('fails closed on unsupported MIME, oversized payload, invalid temperature/language, and empty provider list', async () => {
    const basePolicy = loadSttCapabilityPolicy();
    const oversizedBytes = Buffer.from([1, 2, 3, 4, 5]);
    const tightLimit = oversizedBytes.byteLength - 1;
    const tightPolicy = { ...basePolicy, maxPayloadBytes: tightLimit };
    const graphRegistry = createSttCapabilityRegistry({ policy: tightPolicy, providers: [] });

    const badMime = await dispatchGraphContract(
      STT_TRANSCRIBE_CONTRACT_ID,
      makeCtx({ bytes: Buffer.from([1, 2]), mimeType: 'text/plain' }),
      graphRegistry,
    );
    expect(badMime.ok).toBe(false);
    expect(badMime.error).toBe('UNSUPPORTED_MEDIA_TYPE');

    const oversized = await dispatchGraphContract(
      STT_TRANSCRIBE_CONTRACT_ID,
      makeCtx({ bytes: Buffer.from([1, 2, 3, 4, 5]), mimeType: 'audio/pcm' }),
      graphRegistry,
    );
    expect(oversized.ok).toBe(false);
    expect(oversized.error).toBe('PAYLOAD_TOO_LARGE');

    const badTemp = await dispatchGraphContract(
      STT_TRANSCRIBE_CONTRACT_ID,
      makeCtx({ bytes: Buffer.from([1, 2]), mimeType: 'audio/pcm', temperature: 2.5 }),
      graphRegistry,
    );
    expect(badTemp.ok).toBe(false);
    expect(badTemp.error).toBe('INVALID_INPUT');

    const badLang = await dispatchGraphContract(
      STT_TRANSCRIBE_CONTRACT_ID,
      makeCtx({ bytes: Buffer.from([1, 2]), mimeType: 'audio/pcm', language: '../ko' }),
      graphRegistry,
    );
    expect(badLang.ok).toBe(false);
    expect(badLang.error).toBe('INVALID_INPUT');

    const noProvider = await dispatchGraphContract(
      STT_TRANSCRIBE_CONTRACT_ID,
      makeCtx({ bytes: Buffer.from([1, 2]), mimeType: 'audio/pcm' }),
      graphRegistry,
    );
    expect(noProvider.ok).toBe(false);
    expect(noProvider.error).toBe('STT_NO_AVAILABLE_PROVIDER');
  });
});
