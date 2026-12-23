import { describe, expect, test } from 'bun:test';
import {
  grokQuotaFromUsageJson,
  grokWeeklyUsedPctFromUsageJson,
  readLaunchUsageJsonOutput,
} from './dev-cli.js';

const sampleRowsJson = JSON.stringify({
  rows: [
    {
      provider: 'grok',
      credits: {
        status: 'ok',
        periodType: 'USAGE_PERIOD_TYPE_WEEKLY',
        usedPercent: 72,
      },
    },
  ],
  accountCounts: {},
});

describe('readLaunchUsageJsonOutput', () => {
  test('0 with rows returns stdout and preserves weekly usage', () => {
    const out = readLaunchUsageJsonOutput({ status: 0, signal: null, stdout: sampleRowsJson });
    expect(out).toBe(sampleRowsJson);
    expect(grokWeeklyUsedPctFromUsageJson(out!)).toBe(72);
    expect(grokQuotaFromUsageJson(out!)).toBe('usable');
  });

  test('1 with rows (one account red) returns stdout like status 0', () => {
    const out = readLaunchUsageJsonOutput({ status: 1, signal: null, stdout: sampleRowsJson });
    expect(out).toBe(sampleRowsJson);
    expect(grokWeeklyUsedPctFromUsageJson(out!)).toBe(72);
    expect(grokQuotaFromUsageJson(out!)).toBe('usable');
  });

  test('1 without JSON returns null (failed measurement)', () => {
    expect(readLaunchUsageJsonOutput({ status: 1, signal: null, stdout: 'not json\n' })).toBeNull();
    expect(readLaunchUsageJsonOutput({ status: 1, signal: null, stdout: '' })).toBeNull();
  });

  test('1 with JSON without rows returns null (failed measurement)', () => {
    expect(readLaunchUsageJsonOutput({ status: 1, signal: null, stdout: JSON.stringify({ error: 'failed' }) })).toBeNull();
    expect(readLaunchUsageJsonOutput({ status: 1, signal: null, stdout: JSON.stringify({ rows: 'invalid' }) })).toBeNull();
  });

  test('2 with rows returns null (failed measurement)', () => {
    expect(readLaunchUsageJsonOutput({ status: 2, signal: null, stdout: sampleRowsJson })).toBeNull();
  });

  test('timeout or signal returns null (failed measurement)', () => {
    expect(readLaunchUsageJsonOutput({ status: null, signal: 'SIGTERM', stdout: sampleRowsJson })).toBeNull();
    expect(readLaunchUsageJsonOutput({ status: null, signal: null, stdout: '' })).toBeNull();
  });
});
