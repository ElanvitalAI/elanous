import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RUN_REPORT_ID_ENV, RUN_REPORT_ROOT_ENV, runReportOutbox, writeRunReport } from './run-report-outbox.js';
import { loadFleetBatchPolicy, runFleetBatch, type RunFleetBatchInput } from './fleet-batch.js';

test('two processes keep complete independent reports for the same ending', async () => {
  const root = mkdtempSync(join(tmpdir(), 'run-reports-'));
  try {
    const module = pathToFileURL(join(import.meta.dir, 'run-report-outbox.ts')).href;
    const script = `import { writeRunReport } from ${JSON.stringify(module)}; for (let i=0;i<10;i++) writeRunReport(process.env.TEST_REPORT_ROOT,{endingId:'batch-1/goal-1#1',source:process.env.TEST_REPORT_SOURCE,phase:'progress'});`;
    const child = (source: 'run' | 'batch') => Bun.spawn([process.execPath, '-e', script], {
      env: { ...process.env, TEST_REPORT_ROOT: root, TEST_REPORT_SOURCE: source }, stdout: 'ignore', stderr: 'pipe',
    });
    const a = child('run'), b = child('batch');
    expect(await Promise.all([a.exited, b.exited])).toEqual([0, 0]);
    const dir = runReportOutbox(root);
    const names = readdirSync(dir);
    expect(names.length).toBe(20);
    expect(names.every(name => name.endsWith('.json'))).toBe(true);
    const rows = names.map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')));
    expect(rows.filter(row => row.source === 'run').length).toBe(10);
    expect(rows.filter(row => row.source === 'batch').length).toBe(10);
    expect(rows.every(row => row.endingId === 'batch-1/goal-1#1' && row.phase === 'progress')).toBe(true);
    expect(new Set(rows.map(row => row.eventId)).size).toBe(20);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a failed write is an error and cannot create an ending report', () => {
  const root = mkdtempSync(join(tmpdir(), 'run-reports-fail-'));
  try {
    const file = join(root, 'not-a-directory');
    writeFileSync(file, 'occupied');
    expect(() => writeRunReport(file, { endingId: 'batch-1/goal-1#1', source: 'run', phase: 'end', status: 'done' })).toThrow();
    expect(readFileSync(file, 'utf8')).toBe('occupied');
    expect(() => writeRunReport(root, { endingId: '', source: 'run', phase: 'end', status: 'done' })).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an interrupted temporary write does not replace earlier or later complete reports', () => {
  const root = mkdtempSync(join(tmpdir(), 'run-reports-cut-'));
  try {
    const dir = runReportOutbox(root);
    mkdirSync(dir, { recursive: true });
    writeRunReport(root, { endingId: 'batch-1/goal-1#1', source: 'run', phase: 'start' });
    writeFileSync(join(dir, '.interrupted.tmp'), '{"version":');
    writeRunReport(root, { endingId: 'batch-1/goal-1#1', source: 'run', phase: 'end', status: 'failed' });
    const reports = readdirSync(dir).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')));
    expect(reports.map(row => row.phase).sort()).toEqual(['end', 'start']);
    expect(reports.find(row => row.phase === 'end')?.status).toBe('failed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a real failing SI graph writes a failed run ending rather than done', async () => {
  const root = mkdtempSync(join(tmpdir(), 'run-reports-graph-fail-'));
  try {
    const fixture = join(import.meta.dir, '../ux-sim/sim-world/fleet/fixtures/run-ending-body.ts');
    const child = Bun.spawn([process.execPath, fixture], { env: { ...process.env, ELANOUS_STATE_DIR: root,
      [RUN_REPORT_ID_ENV]: 'batch-1/goal-1#1', [RUN_REPORT_ROOT_ENV]: root, TEST_REPORT_FAIL: '1' }, stdout: 'ignore', stderr: 'ignore' });
    expect(await child.exited).not.toBe(0);
    const dir = runReportOutbox(root);
    const rows = readdirSync(dir).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')));
    expect(rows.filter(row => row.phase === 'end').map(row => [row.endingId, row.source, row.status]))
      .toEqual([['batch-1/goal-1#1', 'run', 'failed']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an unreadable collection does not invent a batch ending', async () => {
  const root = mkdtempSync(join(tmpdir(), 'run-reports-unread-'));
  try {
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn() { return { ok: true, workerId: 'w1', driver: 'child-harness', selection: null }; },
      async collect() { return { refused: 'unreadable' }; },
      async stop() { return { ok: false, refused: 'not requested' }; },
    };
    const result = await runFleetBatch({ goals: [{ id: 'one', goal: 'one goal' }], kind: 'child-harness', fleet,
      params: { workdir: { stateRoot: root } }, host: { hostname: 'sim', totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0 },
      policy: loadFleetBatchPolicy(), sleep: async () => {} });
    expect(result.envelopes[0]!.state).toBe('failed');
    const dir = runReportOutbox(root);
    const rows = readdirSync(dir).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')));
    expect(rows.map(row => [row.source, row.phase])).toEqual([['batch', 'start']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
