import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppRunLog, type AppRunLogRecord } from '../nexus/apps/app-run-log.js';

export interface AppRunLogSceneContext {
  readonly universeRoot: string;
}

export function run(ctx: AppRunLogSceneContext): {
  readonly pageLogs: AppRunLogRecord[];
  readonly maskedLogs: AppRunLogRecord[];
  readonly boundedLogs: AppRunLogRecord[];
  readonly boundedBytes: number;
} {
  const app = createAppRunLog({ root: ctx.universeRoot, ownerId: 'owner-1', runId: 'crashed-run', version: '2026.12.29', secrets: ['vault-value'] });
  app.append('stdout', 'booted\nlast line before crash\n');
  app.append('stderr', 'Error: stopped\n    at run (app.ts:2:9)\n');
  app.close();

  const masked = createAppRunLog({ root: ctx.universeRoot, ownerId: 'owner-1', runId: 'masked-run', version: '2026.12.29', secrets: ['vault-value'] });
  masked.append('stdout', 'vault-value\n');
  masked.close();

  // 출처: .rules/30-harness/testing-gates.md R-TST36 — small fixture limits exercise bounded log rotation with the stream below, not a production budget.
  const bounded = createAppRunLog({ root: ctx.universeRoot, ownerId: 'owner-1', runId: 'streaming-run', version: '2026.12.29', policy: { maxFileBytes: 1024, maxFiles: 2 } });
  for (let index = 0; index < 100; index += 1) bounded.append('stdout', `line-${index}\n`);
  bounded.close();
  const boundedBytes = readdirSync(bounded.directory).reduce((sum, name) => sum + statSync(join(bounded.directory, name)).size, 0);

  return { pageLogs: app.read(), maskedLogs: masked.read(), boundedLogs: bounded.read(), boundedBytes };
}

describe('nexus/APPS-RUN-LOG', () => {
  test('run(ctx) proves the app page keeps crash output, masks vault values, and bounds a stream', () => {
    const result = run({ universeRoot: mkdtempSync(join(tmpdir(), 'nexus-apps-run-log-')) });
    const lines = result.pageLogs.map(record => record.line);

    // C1: stdout/stderr page rows retain time, stream, version, and the final crash lines.
    expect(lines).toEqual(['booted', 'last line before crash', 'Error: stopped', '    at run (app.ts:2:9)']);
    expect(result.pageLogs.every(record => record.time.length > 0 && record.version === '2026.12.29')).toBe(true);
    expect(result.pageLogs.map(record => record.stream)).toEqual(['stdout', 'stdout', 'stderr', 'stderr']);
    // C2: a vault value never appears in the kept record.
    expect(result.maskedLogs[0]?.line).toBe('[redacted · 11 characters]');
    // E1: an unending writer retains newest records and remains within the policy byte cap.
    expect(result.boundedLogs.at(-1)?.line).toBe('line-99');
    expect(result.boundedBytes).toBeLessThanOrEqual(2 * 1024);
    // U1: opening the log tab reads both normal lines and a stack-bearing error oldest-first.
    expect(result.pageLogs.filter(record => record.stream === 'stderr').map(record => record.line)).toEqual(['Error: stopped', '    at run (app.ts:2:9)']);
  });
});
