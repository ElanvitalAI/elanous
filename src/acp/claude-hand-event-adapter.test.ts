import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess, spawn } from 'node:child_process';
import { ClaudeHandEventAdapter } from './claude-hand-event-adapter.js';
import { runClaudeHandTurn } from './claude-hand-runner.js';

describe('Claude hand credential source', () => {
  test('reports the observed init source without claiming a subscription', () => {
    const events: unknown[] = [];
    const adapter = new ClaudeHandEventAdapter((kind, payload) => events.push({ kind, payload }));
    const fixture = readFileSync(new URL('../../test/fixtures/claude-stream-json-live-20261201.jsonl', import.meta.url), 'utf8');
    adapter.frame(JSON.parse(fixture.split('\n')[0]!));
    expect(events).toEqual([{ kind: 'session.updated', payload: {
      hand: 'claude-code', sessionId: 'live-20261201', state: 'ready', model: 'claude-default',
      permissionMode: 'default', version: '2.1.332', apiKeySource: 'none', credentialPath: 'no-api-key-reported',
    } }]);
  });

  test('runner delivers the recorded live init classification to its event sink', async () => {
    const recording = readFileSync(new URL('../../test/fixtures/claude-stream-json-live-20261201.jsonl', import.meta.url), 'utf8');
    const onEvents: unknown[] = [];
    let childEnv: NodeJS.ProcessEnv | undefined;
    const fakeSpawn = ((_binary: string, _args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => {
      childEnv = options.env;
      const proc = new EventEmitter() as ChildProcess;
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      Object.assign(proc, { stdin, stdout, stderr });
      queueMicrotask(() => {
        stdout.end(recording);
        setTimeout(() => proc.emit('close', 0, null), 10);
      });
      return proc;
    }) as unknown as typeof spawn;
    const receipt = await runClaudeHandTurn({
      prompt: 'fixture', cwd: '.', spawnImpl: fakeSpawn,
      env: { ANTHROPIC_API_KEY: 'synthetic-secret-do-not-emit' },
      onEvent: (kind, payload) => onEvents.push({ kind, payload }),
    });
    expect(receipt.events[0]).toMatchObject({ kind: 'session.updated', payload: {
      apiKeySource: 'none', credentialPath: 'no-api-key-reported',
    } });
    expect(onEvents).toEqual([...receipt.events]);
    expect(childEnv?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(JSON.stringify(onEvents)).not.toContain('synthetic-secret-do-not-emit');
    expect(receipt.ok).toBe(true);
  });

  test('preserves recognized source labels while classifying them', () => {
    for (const source of ['ANTHROPIC_API_KEY', 'apiKeyHelper', '/login managed key', 'user', 'project', 'org', 'temporary', 'oauth']) {
      const events: unknown[] = [];
      const adapter = new ClaudeHandEventAdapter((kind, payload) => events.push({ kind, payload }));
      adapter.frame({ type: 'system', subtype: 'init', apiKeySource: source });
      expect(events).toEqual([{ kind: 'session.updated', payload: {
        hand: 'claude-code', sessionId: undefined, state: 'ready', apiKeySource: source,
        credentialPath: source === 'oauth' ? 'oauth-reported' : 'api-key-source-reported',
      } }]);
    }
  });

  test('does not forward unrecognized credential data and does not guess when missing', () => {
    for (const source of ['synthetic-secret-do-not-emit', undefined]) {
      const events: unknown[] = [];
      const adapter = new ClaudeHandEventAdapter((kind, payload) => events.push({ kind, payload }));
      adapter.frame({ type: 'system', subtype: 'init', apiKeySource: source });
      expect(events).toEqual([{ kind: 'session.updated', payload: {
        hand: 'claude-code', sessionId: undefined, state: 'ready', credentialPath: 'unknown',
      } }]);
      expect(JSON.stringify(events)).not.toContain('synthetic-secret-do-not-emit');
    }
  });
});
