import { expect, test } from 'bun:test';
import { repeatPromise } from './repeat-promise.js';
import { failures, promoteRepeatFailures, recordFailure } from './index.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsNumber } from '../ops-values/reader.js';

test('repeat promises name the test, command answer, or measured number without the old generic promise', () => {
  const base = { id: 'R', line: 'diagnostic', count: 3, submitted: Date.parse('2026-12-31T00:00:00Z'), lastSeen: Date.parse('2026-12-31T01:00:00Z') };
  const testPromise = repeatPromise({ ...base, kind: 'test', ref: 'src/check.test.ts > suite > red case' })!;
  expect(testPromise.promise).toBe('This recorded failure does not come back: src/check.test.ts > suite > red case');
  expect(testPromise.promise).not.toStartWith('Remove the cause');

  const commandPromise = repeatPromise({ ...base, line: 'probe failed', command: 'eln fleet probe', answer: 'green' })!;
  expect(commandPromise.promise).toContain('eln fleet probe');
  expect(commandPromise.promise).toContain('green');

  const numberPromise = repeatPromise({ ...base, line: 'KPI 60 below target 80', command: 'eln kpi read' })!;
  expect(numberPromise.promise).toContain('60');
  expect(numberPromise.promise).toContain('80');
  expect(numberPromise.promise).toContain('eln kpi read');
  expect(commandPromise.body).toContain('Seen 3 times');
  expect(commandPromise.body).toContain('first 2026-12-31T00:00:00.000Z');
  expect(commandPromise.body).toContain('last 2026-12-31T01:00:00.000Z');
  expect(commandPromise.body).toContain('eln fail show R');
});

test('persisted Failure is accepted and repeat promotion retains one structural cause on retry', () => {
  const root = mkdtempSync(join(tmpdir(), 'repeat-promise-types-'));
  try {
    const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
    for (let i = 0; i < min; i++) {
      recordFailure('probe failed', { kind: 'loop', ref: 'probe', command: 'eln probe', answer: 'healthy' }, root, i + 1);
    }
    const row = failures(root)[0]!;
    expect(repeatPromise(row)?.promise).toBe('The command «eln probe» answers «healthy» when this failure is gone again.');
    const cells: Array<{ doneCriterion?: string }> = [];
    promoteRepeatFailures(root, 100, (_version, cell) => cells.push(cell));
    promoteRepeatFailures(root, 101, (_version, cell) => cells.push(cell));
    expect(cells).toHaveLength(1);
    expect(cells[0]!.doneCriterion).toBe('The command «eln probe» answers «healthy» when this failure is gone again.');
    expect(failures(root)[0]!.structCell).toBeDefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('promoteRepeatFailures leaves waits and state-only observations in the inbox, and joins one cause', () => {
  const root = mkdtempSync(join(tmpdir(), 'repeat-promise-'));
  try {
    const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
    const hit = (line: string, ref: string, kind: 'loop' | 'test' = 'loop') => {
      for (let i = 0; i < min; i++) recordFailure(line, { kind, ref, by: 'SIM' }, root, i + 1);
    };
    hit('Fleet seats are free while goals wait: host-unfit', 'fleet');
    hit('Body hand-tab: stalled', 'worker:one');
    hit('Host environment suspected', 'host');
    hit('same test fault', 'src/same.test.ts > suite > case', 'test');
    // A distinct test case in the same file is one repair cause, not a second cell.
    hit('same test fault', 'src/same.test.ts > suite > case', 'test');
    const cells: Array<{ id: string; doneCriterion?: string; body?: string }> = [];
    promoteRepeatFailures(root, 100, (_version, cell) => cells.push(cell));
    expect(cells).toHaveLength(1);
    expect(cells[0]!.id).toStartWith('FAIL-STRUCT-');
    expect(cells[0]!.doneCriterion).not.toStartWith('Remove the cause');
    expect(cells[0]!.doneCriterion).toContain('src/same.test.ts > suite > case');
    expect(cells[0]!.body).toContain('eln fail show');
    const rows = failures(root);
    for (const line of ['Fleet seats are free while goals wait: host-unfit', 'Body hand-tab: stalled', 'Host environment suspected']) {
      expect(rows.find(row => row.line === line)).toMatchObject({ count: min, decision: expect.stringContaining('No repair cell') });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
