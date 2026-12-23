import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { debug } from '../debug/log.js';
import { LogStore, registerLogStoreSink } from '../mss/logging/log-store.js';
import { runSelfImplement } from '../self-implement/orchestrator.js';
import { seams } from '../self-implement/test-seams.js';
import { superviseRun } from '../self-dev/run-supervisor.js';
import { collectRetroFacts, parseRetroSince, registerRetroCommands } from './retro-cli.js';
import { readTaskAgentCover } from './tasks-cli.js';

test('dedicated entrance denominator event does not change retro or tasks action aggregates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'entrance-denominator-aggregate-'));
  const now = Date.now();
  const action: { category: string; event: string; data: Record<string, unknown> } = { category: 'task-agent', event: 'action', data: { taskId: 'ta-1', kind: 'review', result: 'done', reason: 'review pass' } };
  const denominator: typeof action = { category: 'task-agent', event: 'entrance-denominator', data: { taskId: 'ta-1', kind: 'entrance-tick', result: 'shadow', reviewed: 3, allowed: 2, refused: 1, reasons: { 'elanous:keep': 1 } } };
  const writeRows = (path: string, rows: typeof action[]) => {
    const store = new LogStore(path);
    store.insertBatch(rows.map((row) => ({ rec: { ts: new Date(now - 1000).toISOString(), ...row }, surface: 'test' })));
    store.close();
  };
  try {
    const withoutPath = join(dir, 'without.db');
    const withPath = join(dir, 'with.db');
    writeRows(withoutPath, [action]);
    writeRows(withPath, [action, denominator]);
    const facts = (path: string) => collectRetroFacts(now - 3600000, [{ name: 'fixture', dbPath: path }], dir).facts;
    expect(facts(withPath)).toEqual(facts(withoutPath));

    const cover = (rows: typeof action[]) => readTaskAgentCover({}, (query) => rows
      .filter((row) => query.exactCategories?.includes(row.category) && query.events?.includes(row.event))
      .map((row, id) => ({ id, ts: new Date(now - 1000).toISOString(), ts_ms: now - 1000, level: 'info', instance: 'test', surface: 'test',
        category: row.category, event: row.event, session_id: null, trace_id: null, data: JSON.stringify(row.data) })));
    expect(cover([action, denominator])).toEqual(cover([action]));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('retro facts reads the requested event families within the time window without changing the ledger', () => {
  const dir = mkdtempSync(join(tmpdir(), 'retro-facts-'));
  const path = join(dir, 'logs.db');
  try {
    const store = new LogStore(path);
    const now = Date.now();
    store.insertBatch([
      { rec: { ts: new Date(now - 25 * 3600000).toISOString(), category: 'self-implement', event: 'rework-blocked-draft-pr', data: { number: 1 } }, surface: 'test' },
      { rec: { ts: new Date(now - 1000).toISOString(), category: 'self-implement', event: 'rework-blocked-draft-pr', data: { number: 2 } }, surface: 'test' },
      { rec: { ts: new Date(now - 900).toISOString(), category: 'self-implement', event: 'lineage-supersede', data: { closed: [1] } }, surface: 'test' },
      { rec: { ts: new Date(now + 3600000).toISOString(), category: 'self-implement', event: 'rework-blocked-draft-pr', data: { number: 999 } }, surface: 'test' },
      { rec: { ts: new Date(now - 800).toISOString(), category: 'self-dev.supervisor', event: 'resolved', data: { stopReason: 'no-progress' } }, surface: 'test' },
      { rec: { ts: new Date(now - 700).toISOString(), category: 'task-agent', event: 'task-agent.action', data: { taskId: 'task-1', kind: 'review', result: 'done', reason: 'review pass' } }, surface: 'test' },
      { rec: { ts: new Date(now - 650).toISOString(), category: 'task-agent', event: 'task-agent.action', data: { taskId: 'task-2', kind: 'review' } }, surface: 'test' },
      { rec: { ts: new Date(now - 625).toISOString(), category: 'task-agent', event: 'task-agent.action', data: { taskId: 'task-3', result: '  ' } }, surface: 'test' },
      { rec: { ts: new Date(now - 624).toISOString(), category: 'task-agent', event: 'action', data: { taskId: 'cli', kind: 'review', result: 'done', reason: 'review pass' } }, surface: 'test' },
      { rec: { ts: new Date(now - 620).toISOString(), category: 'unrelated', event: 'rework-blocked-draft-pr', data: { number: 99 } }, surface: 'test' },
      { rec: { ts: new Date(now - 600).toISOString(), category: 'self-implement', event: 'lineage-supersede', data: { closed: [] } }, surface: 'test' },
      { rec: { ts: new Date(now - 500).toISOString(), category: 'self-implement', event: 'run-rollup', data: { stage: 'merged', runStatus: 'merged' } }, surface: 'test' },
      { rec: { ts: new Date(now - 450).toISOString(), category: 'self-implement', event: 'run-rollup', data: { stage: 'gate-failed', runStatus: 'failed', failureKind: 'gate' } }, surface: 'test' },
      { rec: { ts: new Date(now - 400).toISOString(), category: 'self-implement', event: 'pr-opened', data: { number: 3, autoMerge: false } }, surface: 'test' },
      { rec: { ts: new Date(now - 350).toISOString(), category: 'self-implement', event: 'rework-blocked-draft-pr', data: { number: 4, error: 'create failed' } }, surface: 'test' },
      { rec: { ts: new Date(now - 300).toISOString(), category: 'self-dev.supervisor', event: 'decision', data: { action: 'stop', stopReason: 'provider-exhausted' } }, surface: 'test' },
      { rec: { ts: new Date(now - 250).toISOString(), category: 'self-dev.supervisor', event: 'decision', data: { action: 'relaunch', stopReason: 'retry' } }, surface: 'test' },
    ]);
    store.close();
    expect(parseRetroSince('24h', now)).toBe(now - 86400000);
    expect(() => parseRetroSince('0h', now)).toThrow('--since');
    const result = collectRetroFacts(parseRetroSince('24h', now), [{ name: 'fixture', dbPath: path }], dir);
    expect(result.unavailable).toEqual([]);
    expect(collectRetroFacts(parseRetroSince('24h', now), [{ name: 'missing', dbPath: join(dir, 'missing.db') }], dir)).toMatchObject({ facts: [], unavailable: ['missing'] });
    expect(result.facts.map(f => f.kind)).toEqual(['stop-reason', 'ta-outcome', 'ta-outcome', 'stop-reason', 'draft-death', 'draft-birth']);
    expect(result.facts.at(-1)?.data).toEqual({ number: 2 });
    expect(result.facts.find(f => f.event === 'decision')?.data).toEqual({ action: 'stop', stopReason: 'provider-exhausted' });
    expect(result.facts.filter(f => f.kind === 'ta-outcome').map(f => f.data)).toEqual([
      { taskId: 'cli', kind: 'review', result: 'done', reason: 'review pass' },
      { taskId: 'task-1', kind: 'review', result: 'done', reason: 'review pass' },
    ]);
    // A plain (non-draft) PR open is not a draft birth.
    expect(result.facts.some(f => f.event === 'pr-opened')).toBe(false);
    expect(JSON.parse(JSON.stringify(result)).facts).toHaveLength(6);
    const unchanged = LogStore.openReadOnly(path);
    try { expect(unchanged.query({ sinceMs: now - 26 * 3600000, limit: 100 })).toHaveLength(17); }
    finally { unchanged.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('retro facts reads run incidents newer than --since and keeps the four existing kinds', () => {
  const dir = mkdtempSync(join(tmpdir(), 'retro-incidents-'));
  try {
    const now = Date.now();
    const incidentRoot = join(dir, 'root');
    mkdirSync(join(incidentRoot, 'incidents'), { recursive: true });
    const rows = [
      { runId: 'old', reason: 'crash', status: 1, signal: null, at: new Date(now - 30 * 3600000).toISOString(), seat: 'TC', entrance: 'dev' },
      { runId: 'new', reason: 'killed', status: null, signal: 'SIGKILL', at: new Date(now - 1000).toISOString(), seat: 'MK', entrance: 'harness' },
    ];
    writeFileSync(join(incidentRoot, 'incidents', '2026-10-11.jsonl'), `${rows.map(row => JSON.stringify(row)).join('\n')}\n`);
    const path = join(dir, 'logs.db');
    const store = new LogStore(path);
    store.insertBatch([{ rec: { ts: new Date(now - 500).toISOString(), category: 'self-dev.supervisor', event: 'resolved', data: { stopReason: 'no-progress' } }, surface: 'test' }]);
    store.close();
    const result = collectRetroFacts(now - 24 * 3600000, [{ name: 'fixture', dbPath: path }], incidentRoot);
    expect(result.unavailable).toEqual([]);
    expect(result.facts.filter(f => f.kind === 'incident')).toEqual([
      { store: 'incidents', at: rows[1]!.at, category: 'harness.incident', event: 'killed', kind: 'incident', data: { runId: 'new', seat: 'MK', entrance: 'harness' } },
    ]);
    expect(result.facts.filter(f => f.kind !== 'incident').map(f => f.kind)).toEqual(['stop-reason']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('retro facts: missing incidents dir yields no incident facts and nothing unavailable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'retro-incidents-missing-'));
  try {
    expect(collectRetroFacts(Date.now() - 3600000, [], dir)).toMatchObject({ facts: [], unavailable: [] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('retro facts: unreadable incidents are reported unavailable while logs.db facts remain', () => {
  const dir = mkdtempSync(join(tmpdir(), 'retro-incidents-throw-'));
  try {
    const now = Date.now();
    const incidentRoot = join(dir, 'root');
    mkdirSync(incidentRoot, { recursive: true });
    writeFileSync(join(incidentRoot, 'incidents'), 'not a directory');
    const path = join(dir, 'logs.db');
    const store = new LogStore(path);
    store.insertBatch([{ rec: { ts: new Date(now - 500).toISOString(), category: 'self-dev.supervisor', event: 'resolved', data: { stopReason: 'no-progress' } }, surface: 'test' }]);
    store.close();
    const result = collectRetroFacts(now - 3600000, [{ name: 'fixture', dbPath: path }], incidentRoot);
    expect(result.unavailable).toEqual(['incidents']);
    expect(result.facts.map(f => f.kind)).toEqual(['stop-reason']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('recorded events reach the installed CLI facts JSON', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'retro-cli-recorded-'));
  const stateDir = join(dir, '.elanous-test');
    const previous = process.env.ELANOUS_STATE_DIR;
    // A Pod child routes auto-merge to its host (routePodMergeToHost), so this local-merge test would
    // stop at merge-ready inside a gate Pod. This test exercises the in-process merge seam, so the
    // Pod routing env is removed for its duration to keep the run deterministic anywhere.
    const podSubstrate = process.env.ELANOUS_SUBSTRATE;
    const podName = process.env.ELANOUS_POD_NAME;
    delete process.env.ELANOUS_SUBSTRATE;
    delete process.env.ELANOUS_POD_NAME;
  try {
    process.env.ELANOUS_STATE_DIR = stateDir;
    const nodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    const unregister = registerLogStoreSink(debug.registerSink.bind(debug), 'cli');
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
    expect(unregister).not.toBeNull();
    try {
      const draft = await runSelfImplement({
        feature: 'retro draft birth', maxReworkRounds: 0,
        seams: seams({
          // DRAFT-NOT-ARCHIVE: the default stop keeps a salvage branch, not a draft PR — this test needs the draft birth event.
          draftOnStopMode: () => 'always',
          gate: async () => ({ passed: false, log: 'gate failed' }),
          preservationHasChanges: () => true,
          persistPrBodyArtifact: () => ({ path: join(dir, 'draft-body.md') }),
          openPr: async () => ({ url: 'https://pr/4201', number: 4201 }),
        }),
      });
      expect(draft.abandonedClassification?.classification).toBe('implementation-deficit');
      debug.flush();
      const recorded = LogStore.openReadOnly(join(stateDir, 'logs', 'logs.db'));
      // The run now logs more than 100 events; ask for the one event by name instead of scanning a capped window.
      const birth = recorded.query({ sinceMs: Date.now() - 60_000, events: ['rework-blocked-draft-pr'], limit: 100 })[0];
      recorded.close();
      expect(birth).toBeDefined();
      const priorDraftRunId = JSON.parse(birth!.data ?? '{}').runId as string;
      const goalFile = join(dir, 'retro-goal.md');
      writeFileSync(goalFile, `# Retro draft lineage\n- AskFile: docs/retro-test-ask.md\n\nretro draft lineage`);
      const closed: number[] = [];
      const merged = await runSelfImplement({
        feature: 'retro draft death', autoMerge: true, goalFile: join(dir, 'retro-goal.md'),
        seams: seams({
          reviewDiff: async () => ({ verdict: 'pass', mustFix: [], shouldFix: [], summary: 'review', reviewed: true, diffTruncated: false, diffShownChars: 100, diffTotalChars: 100, diffOmittedFiles: 0 }),
          openPr: async () => ({ url: 'https://pr/4202', number: 4202 }),
          mergePr: async () => ({ merged: true }),
          lineageSupersede: {
            listOpenDrafts: () => [{ number: 4201, runId: priorDraftRunId, openedAt: new Date(Date.now() - 1000).toISOString() }],
            readRunLedger: () => [{ runId: priorDraftRunId, event: 'pr-opened', data: { askFile: 'docs/retro-test-ask.md' } }],
            closeDraft: ({ number }) => { closed.push(number); },
          },
        }),
      });
      expect(merged.stage).toBe('merged');
      expect(closed).toEqual([4201]);
      await superviseRun({
        initial: [], rerun: async () => [], sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
        observe: (event, data) => debug.log('self-dev.supervisor', event, data),
        taskAgentShadow: false,
      });
    } finally {
      unregister?.();
    }
    const actionLog = new LogStore(join(stateDir, 'logs', 'logs.db'));
    actionLog.insertBatch([{ rec: { ts: new Date().toISOString(), category: 'task-agent', event: 'action', data: {
      taskId: 'retro-cli-ta', kind: 'review', result: 'shadow', rationale: 'review passed', pr: 4201,
      runId: 'retro-run', original: 'review', checklistId: 'retro-check',
    } }, surface: 'test' }]);
    actionLog.close();
    const run = Bun.spawnSync([process.execPath, 'bin/elanous.mjs', '--test-state-dir', stateDir, 'retro', 'facts', '--since', '24h', '--json'], {
      cwd: process.cwd(), env: { ...process.env, ELANOUS_STATE_DIR: stateDir }, stdout: 'pipe', stderr: 'pipe',
    });
    expect(new TextDecoder().decode(run.stderr)).not.toContain('error:');
    expect(run.exitCode).toBe(0);
    const output = JSON.parse(new TextDecoder().decode(run.stdout));
    expect(output.facts.length).toBeGreaterThan(0);
    // The merged (non-draft) PR 4202 is not a draft birth; only the rework-blocked draft 4201 is.
    expect(output.facts.filter((fact: { kind: string }) => fact.kind === 'draft-birth')).toHaveLength(1);
    expect(output.facts.some((fact: { event: string }) => fact.event === 'pr-opened')).toBe(false);
    expect(output.facts.filter((fact: { kind: string }) => fact.kind === 'ta-outcome')).toHaveLength(1);
    expect(output.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'draft-birth', event: 'rework-blocked-draft-pr', data: expect.objectContaining({ number: 4201 }) }),
      expect.objectContaining({ kind: 'draft-death', event: 'lineage-supersede', data: expect.objectContaining({ closed: [4201] }) }),
      expect.objectContaining({ kind: 'stop-reason', event: 'decision', data: expect.objectContaining({ stopReason: 'converged', action: 'stop' }) }),
      expect.objectContaining({ kind: 'ta-outcome', event: 'action', data: expect.objectContaining({ taskId: 'retro-cli-ta', result: 'shadow' }) }),
    ]));
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
    if (podSubstrate === undefined) delete process.env.ELANOUS_SUBSTRATE;
    else process.env.ELANOUS_SUBSTRATE = podSubstrate;
    if (podName === undefined) delete process.env.ELANOUS_POD_NAME;
    else process.env.ELANOUS_POD_NAME = podName;
    rmSync(dir, { recursive: true, force: true });
  }
  // The action event is seeded in logs.db; the installed CLI must read it back as a retro fact.
}, 120_000);

test('retro facts command is registered and produces JSON', async () => {
  const command = new Command();
  registerRetroCommands(command);
  const lines: string[] = [];
  const original = console.log;
  console.log = (line: string) => { lines.push(line); };
  try { await command.parseAsync(['retro', 'facts', '--since', '24h', '--json'], { from: 'user' }); }
  finally { console.log = original; }
  const parsed = JSON.parse(lines[0]!);
  expect(parsed).toHaveProperty('facts');
  expect(parsed).toHaveProperty('since');
  expect(Array.isArray(parsed.unavailable)).toBe(true);
});

test('retro facts reads only fact events in SQL and emits a timing observation from an injected clock', () => {
  const dir = mkdtempSync(join(tmpdir(), 'retro-timing-'));
  const logs: Array<{ category: string; event: string; data: unknown }> = [];
  const spy = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: unknown) => {
    logs.push({ category, event, data });
  }) as typeof debug.log);
  try {
    const now = Date.now();
    const path = join(dir, 'logs.db');
    const store = new LogStore(path);
    store.insertBatch([
      { rec: { ts: new Date(now - 500).toISOString(), category: 'self-dev.supervisor', event: 'resolved', data: { stopReason: 'no-progress' } }, surface: 'test' },
      ...['tick', 'frame', 'poll'].map(event => ({ rec: { ts: new Date(now - 400).toISOString(), category: 'noise', event, data: {} }, surface: 'test' })),
    ]);
    store.close();
    let tick = 0;
    const result = collectRetroFacts(now - 3600000, [{ name: 'fixture', dbPath: path }], dir, () => (tick += 10));
    expect(result.facts.map(fact => fact.kind)).toEqual(['stop-reason']);
    // The noise rows never leave SQLite: only the one fact-event row is scanned.
    expect(result.timing).toEqual({ totalMs: 50, rowsScanned: 1, pages: 1, incidentsMs: 10,
      stores: [{ name: 'fixture', ms: 10, rows: 1, pages: 1 }] });
    expect(logs.find(entry => entry.category === 'retro' && entry.event === 'facts-timing'))
      .toMatchObject({ data: { facts: 1, rowsScanned: 1, totalMs: 50, stores: [{ name: 'fixture' }] } });
  } finally { spy.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
});
