import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import {
  executeApiTry,
  parseHeaderFlags,
  redactCliHeaders,
  registerApiTryCommand,
  validateApiTryUrl,
} from './api-try-cli.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('APP-API-TRY-CLI', () => {
  test('dry-run returns sanitized request plan with redacted authorization headers and zero fetch calls', async () => {
    let fetchCalls = 0;
    const summary = await executeApiTry(
      {
        url: 'http://127.0.0.1:31415/v1/apps/demo/orders',
        method: 'post',
        headers: ['Authorization: Bearer secret-demo-token', 'Content-Type: application/json'],
        data: JSON.stringify({ item: 'latte' }),
        dryRun: true,
      },
      {
        fetchFn: (async () => {
          fetchCalls += 1;
          return new Response('should-not-run');
        }) as unknown as typeof fetch,
      },
    );

    expect(fetchCalls).toBe(0);
    expect(summary.ok).toBe(true);
    expect(summary.mode).toBe('dry-run');
    expect(summary.headers.authorization).toBe('[REDACTED]');
    expect(summary.headers['content-type']).toBe('application/json');
    expect(JSON.stringify(summary)).not.toContain('secret-demo-token');
  });

  test('replays matching HAR 1.2 entry offline via --sim-har and fails closed on non-http schemes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'api-try-har-'));
    tempDirs.push(dir);
    const harPath = join(dir, 'sample.har');
    writeFileSync(
      harPath,
      JSON.stringify({
        log: {
          version: '1.2',
          entries: [
            {
              request: { method: 'GET', url: 'https://demo.example.test/api/status' },
              response: {
                status: 200,
                statusText: 'OK',
                headers: [
                  { name: 'Content-Type', value: 'application/json' },
                  { name: 'Set-Cookie', value: 'sid=hidden' },
                ],
                content: { text: JSON.stringify({ healthy: true }) },
              },
            },
          ],
        },
      }),
      'utf8',
    );

    const lines: string[] = [];
    const errors: string[] = [];
    const cli = new Command();
    registerApiTryCommand(cli, {
      out: { log: (l) => lines.push(l), error: (e) => errors.push(e) },
      exit: () => {},
    });
    await cli.parseAsync(
      ['api', 'try', 'https://demo.example.test/api/status', '--sim-har', harPath, '--json'],
      { from: 'user' },
    );

    expect(errors).toEqual([]);
    const parsed = JSON.parse(lines[0]!) as {
      ok: boolean;
      mode: string;
      status: number;
      headers: Record<string, string>;
      bodyJson: { healthy: boolean };
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.mode).toBe('sim-har');
    expect(parsed.status).toBe(200);
    expect(parsed.headers['set-cookie']).toBe('[REDACTED]');
    expect(parsed.bodyJson).toEqual({ healthy: true });

    expect(() => validateApiTryUrl('file:///etc/passwd')).toThrow('unsupported URL scheme');
    expect(() => parseHeaderFlags(['malformed-header'])).toThrow('invalid --header format');
    expect(redactCliHeaders({ 'X-API-Key': 'k123' })['x-api-key']).toBe('[REDACTED]');
  });

  test('executes live request via injected fetchFn and reports status and redacted headers', async () => {
    let clock = 5_000;
    const result = await executeApiTry(
      {
        url: 'http://127.0.0.1:31415/v1/health',
        method: 'GET',
      },
      {
        nowMs: () => {
          const val = clock;
          clock += 14;
          return val;
        },
        fetchFn: (async () =>
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json', 'set-cookie': 'tok=secret' },
          })) as unknown as typeof fetch,
      },
    );

    expect(result.ok).toBe(true);
    expect(result.mode).toBe('live');
    expect(result.status).toBe(200);
    expect(result.latencyMs).toBe(14);
    expect(result.headers['set-cookie']).toBe('[REDACTED]');
    expect(result.bodyJson).toEqual({ ok: true });
  });
});
