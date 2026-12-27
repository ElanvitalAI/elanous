import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordStudioInstall, studioInstallSummary } from './installs.js';

test('seven-day install shares are per studio and damaged records are not counted', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-installs-'));
  try {
    expect(studioInstallSummary(root, Date.parse('2026-12-24T00:00:00.000Z'))).toEqual([]);
    mkdirSync(join(root, 'studio-measures'));
    const file = join(root, 'studio-measures', 'installs.jsonl');
    writeFileSync(file, [
      '{"studio":"atelier","at":"2026-12-17T00:00:00.000Z","success":true}',
      '{"studio":"atelier","at":"2026-12-24T00:00:00.000Z","success":false}',
      '{"studio":"atelier","at":"2026-12-16T23:59:59.999Z","success":false}',
      '{"studio":"atelier","at":"2026-12-24T00:00:00.001Z","success":false}',
      '{"studio":"finance","at":"2026-12-23T00:00:00.000Z","success":true}',
    ].join('\n') + '\n');
    const result = studioInstallSummary(root, Date.parse('2026-12-24T00:00:00.000Z'));
    expect(result.map(row => [row.studio, row.attempts, row.successes, row.successRate])).toEqual([
      ['atelier', 2, 1, 0.5], ['finance', 1, 1, 1],
    ]);
    writeFileSync(file, '{broken\n');
    expect(() => studioInstallSummary(root)).toThrow('Invalid studio install measurement');
    writeFileSync(file, '{"studio":"atelier","at":"2026-12-24T00:00:00.000Z","success":"unknown"}\n');
    expect(() => studioInstallSummary(root)).toThrow('Invalid studio install measurement');
    expect(() => recordStudioInstall(root, '../private', true)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
