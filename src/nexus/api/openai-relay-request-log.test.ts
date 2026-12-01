import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildOpenAiRelayRequestLogEntry,
  logOpenAiRelayRequest,
  resolveOpenAiRelayPeer,
  sanitizeRelayModelName,
  sanitizeRelayPathname,
} from './openai-relay-request-log.js';

describe('openai-relay-request-log', () => {
  test('emits structured openai-relay/request entry with peer, model, status, and latency', () => {
    const captured: Array<{ category: string; event: string; data: Record<string, unknown> }> = [];

    const entry = logOpenAiRelayRequest(
      {
        peerAddress: '::ffff:100.64.12.34',
        method: 'post',
        pathname: '/v1/chat/completions?api_key=sk-should-not-leak',
        model: 'fixture-model-a',
        stream: true,
        status: 200,
        startedAtMs: 1_000,
        finishedAtMs: 1_245,
      },
      (category, event, data) => {
        captured.push({ category, event, data });
      },
    );

    expect(entry).toEqual({
      peer: '100.64.12.34',
      method: 'POST',
      path: '/v1/chat/completions',
      model: 'fixture-model-a',
      stream: true,
      status: 200,
      latencyMs: 245,
      outcome: 'ok',
    });

    expect(captured).toHaveLength(1);
    expect(captured[0].category).toBe('openai-relay');
    expect(captured[0].event).toBe('request');
    const serialized = JSON.stringify(captured[0]);
    expect(serialized).not.toContain('sk-should-not-leak');
  });

  test('strips secrets, query strings, authorization headers, and unsafe model payloads', () => {
    const headers = new Headers({
      authorization: 'Bearer super-secret-shared-token',
      'x-forwarded-for': '100.100.1.5, 10.0.0.1',
    });

    const entry = buildOpenAiRelayRequestLogEntry({
      peerAddress: null,
      headers,
      method: 'POST',
      pathname: '/v1/chat/completions?token=secret-value#frag',
      model: 'Bearer sk-not-a-model with spaces',
      stream: false,
      status: 401,
      startedAtMs: 5_000,
      finishedAtMs: 5_012,
    });

    expect(entry.peer).toBe('100.100.1.5');
    expect(entry.path).toBe('/v1/chat/completions');
    expect(entry.model).toBeNull();
    expect(entry.status).toBe(401);
    expect(entry.outcome).toBe('client-error');

    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain('super-secret-shared-token');
    expect(serialized).not.toContain('secret-value');
    expect(serialized).not.toContain('sk-not-a-model');
  });

  test('classifies 5xx server errors and handles missing peer gracefully', () => {
    expect(resolveOpenAiRelayPeer(undefined, null)).toBe('unknown');
    expect(sanitizeRelayModelName('vendor/example-model-b')).toBe('vendor/example-model-b');
    expect(sanitizeRelayPathname('v1/models?x=1')).toBe('/v1/models');

    const entry = buildOpenAiRelayRequestLogEntry({
      peerAddress: '100.64.0.9',
      method: 'GET',
      pathname: '/v1/models',
      status: 503,
      startedAtMs: 100,
      finishedAtMs: 118,
    });
    expect(entry.outcome).toBe('server-error');
    expect(entry.latencyMs).toBe(18);
  });

  test('scripts/openai-relay-server.ts wires logOpenAiRelayRequest on every served request', () => {
    const source = readFileSync(
      join(import.meta.dir, '..', '..', '..', 'scripts', 'openai-relay-server.ts'),
      'utf8',
    );
    expect(source).toContain('logOpenAiRelayRequest');
    expect(source).toContain('requestIP');
  });
});
