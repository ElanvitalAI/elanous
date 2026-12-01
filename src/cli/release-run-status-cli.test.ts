import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { simCli } from '../ux-sim/in-process-cli.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { readReleaseGraphSnapshot, reconcileReleaseStatus, registerReleaseRunStatusCommand, renderReleaseRunStatus } from './release-run-status-cli.js';

test('release status reads immutable counts and reports missing or incompatible ledgers unknown', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-snapshot-')); roots.push(root);
  const ledger = join(root, 'ledger');
  const app = new Command();
  registerReleaseRunStatusCommand(app.command('release'), { ledgerRoot: () => ledger, debugDir: () => join(root, 'logs') });
  const lines: string[] = [];
  const original = console.log; console.log = (line?: unknown) => { lines.push(String(line ?? '')); };
  const run = async () => { lines.length = 0; await app.parseAsync(['node', 'test', 'release', 'status', '0.3.7']); return lines.join('\n'); };
  try {
    const missing = await run();
    expect(missing).toContain('🟢unknown'); expect(missing).toContain('complete=false');
    expect(existsSync(ledger)).toBe(false);
    mkdirSync(join(ledger, 'release'), { recursive: true });
    const path = join(ledger, 'release', 'features.sqlite');
    const db = new Database(path);
    db.exec('CREATE TABLE imported_versions (version TEXT, json_hash TEXT); CREATE TABLE assignments (version TEXT, status TEXT);');
    db.exec("INSERT INTO imported_versions VALUES ('0.3.7', NULL); INSERT INTO assignments VALUES ('0.3.7','green'), ('0.3.7','yellow'), ('0.3.7','yellow'), ('0.3.7','red'), ('0.3.7','done');"); db.close();
    const known = await run();
    expect(known).toContain('🟢1 🟡2 🔴1 ✅1'); expect(known).toContain('snapshot 읽기');
    const invalidDb = new Database(path); invalidDb.exec('DROP TABLE assignments'); invalidDb.close();
    const invalid = await run(); expect(invalid).toContain('🟢unknown'); expect(invalid).toContain('complete=false');
    expect(existsSync(`${path}-wal`)).toBe(false); expect(existsSync(`${path}-shm`)).toBe(false);
  } finally { console.log = original; }
});

test('actual release status does not import legacy JSON, create a ledger or migrate an old SQLite ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-status-legacy-')); roots.push(root);
  const release = join(root, 'release');
  const versionDir = join(release, '0.3.7');
  mkdirSync(versionDir, { recursive: true });
  const legacy = join(versionDir, 'checklist.json');
  writeFileSync(legacy, JSON.stringify({ version: '0.3.7', items: [{ id: 'LEGACY', title: 'legacy item', status: 'green', updatedAt: '2026-01-01', updatedBy: 'fixture' }], history: [] }));
  const ledger = join(release, 'features.sqlite');
  const file = (path: string) => ({ bytes: readFileSync(path).toString('base64'), mtime: statSync(path).mtimeMs });
  const run = () => simCli([`--test=${root}`, 'release', 'status', '0.3.7'], {
    mode: 'spawn', stateRoot: root, allowPaths: [['release', 'status']], timeoutMs: 60_000,
    env: { HOME: root, ELANOUS_STATE_DIR: root },
  });
  const legacyBefore = file(legacy);
  const missing = await run();
  expect(missing.exitCode, missing.stderr).toBe(0);
  expect(missing.stdout).toContain('🟢unknown');
  expect(missing.stdout).toContain('complete=false');
  expect(existsSync(ledger)).toBe(false);
  expect(readdirSync(release).sort()).toEqual(['0.3.7']);
  expect(file(legacy)).toEqual(legacyBefore);

  // Old schema has real rows but lacks the current imported_versions table: a writable
  // initializer would create/migrate tables and could import the legacy checklist.
  const db = new Database(ledger);
  db.exec("CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT); INSERT INTO features VALUES ('OLD', 'existing'); CREATE TABLE assignments (feature_id TEXT, version TEXT, status TEXT); INSERT INTO assignments VALUES ('OLD', '0.3.7', 'yellow');");
  db.close();
  const rows = () => {
    const reader = new Database(ledger, { readonly: true });
    try { return { schema: reader.query("SELECT name, sql FROM sqlite_master WHERE type='table' ORDER BY name").all(), features: reader.query('SELECT COUNT(*) AS n FROM features').get(), assignments: reader.query('SELECT COUNT(*) AS n FROM assignments').get() }; }
    finally { reader.close(); }
  };
  const beforeRows = rows();
  expect(beforeRows.features).toEqual({ n: 1 });
  expect(beforeRows.assignments).toEqual({ n: 1 });
  const beforeDb = file(ledger);
  const beforeFiles = readdirSync(release).sort();
  const result = await run();
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toContain('🟢unknown');
  expect(result.stdout).toContain('complete=false');
  expect(file(legacy)).toEqual(legacyBefore);
  expect(file(ledger)).toEqual(beforeDb);
  expect(readdirSync(release).sort()).toEqual(beforeFiles);
  expect(rows()).toEqual(beforeRows);
}, 180_000);

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('release status CLI selects the newest full run and scopes long-lived recheck events by runId', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-status-cli-'));
  roots.push(root);
  const ledger = join(root, 'ledger');
  const logs = join(root, 'logs');
  const runDir = join(ledger, 'graph-runs', 'release-loop');
  mkdirSync(runDir, { recursive: true });
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(runDir, 'newest.json'), JSON.stringify({ runId: 'newest', status: 'failed', startedAt: '2026-11-08T01:00:00Z',
    input: { version: '0.3.7' }, nodes: [
      { nodeId: 'version-release', startedAt: '2026-11-08T01:00:01Z', endedAt: '2026-11-08T01:00:02Z', output: '{"commit":"cut","introduced":1}' },
      { nodeId: 'export-check', startedAt: '2026-11-08T01:00:03Z', endedAt: '2026-11-08T01:00:04Z', output: '{"failureClassification":"regression","nextHitl":"approve export retry","introduced":["a"],"preexisting":1,"unmeasured":1,"etaMinutes":30}' },
      { nodeId: 'gate-recheck-summary', startedAt: '2026-11-08T01:00:04Z', endedAt: '2026-11-08T01:00:04Z', output: '{"introduced":["b","a"]}' },
      { nodeId: 'receipt-audit', startedAt: '2026-11-08T01:00:05Z', endedAt: '2026-11-08T01:00:06Z', output: '{"measurement":{"totalFiles":10,"coveredFiles":8,"unmeasuredFiles":2}}' },
      { nodeId: 'residual-run', startedAt: '2026-11-08T01:00:07Z', output: '{"outcome":"running","measurement":{"totalFiles":99,"coveredFiles":0,"unmeasuredFiles":99}}' },
    ] }));
  writeFileSync(join(runDir, 'older.json'), JSON.stringify({ runId: 'older', status: 'failed', startedAt: '2026-11-07T01:00:00Z',
    input: { version: '0.3.7' }, nodes: [{ nodeId: 'version-release', startedAt: '2026-11-07T01:00:01Z', endedAt: '2026-11-09T01:00:00Z' }] }));
  writeFileSync(join(runDir, 'aux.json'), JSON.stringify({ runId: 'aux', status: 'done', startedAt: '2026-11-09T01:00:00Z',
    input: { version: '0.3.7' }, nodes: [{ nodeId: 'rehearsal', startedAt: '2026-11-09T01:00:01Z' }] }));
  mkdirSync(join(runDir, 'newest.json.contexts'), { recursive: true });
  writeFileSync(join(runDir, 'newest.json.contexts', 'gate-progress.jsonl'), '{"completed":80,"total":80}\n');
  writeFileSync(join(logs, 'debug-20261109020000.log'), [
    { ts: '2026-11-09T02:00:00Z', category: 'release-loop.gate', event: 'isolated-recheck-progress', runId: 'newest', data: { runId: 'newest', index: 4, total: 4 } },
    { ts: '2026-11-09T02:00:01Z', category: 'release-loop.gate', event: 'isolated-recheck-progress', runId: 'other', data: { runId: 'other', index: 9, total: 9 } },
    { ts: '2026-11-09T02:00:02Z', category: 'release-loop.gate', event: 'isolated-recheck-progress', data: { index: 7, total: 7 } },
  ].map((row) => JSON.stringify(row)).join('\n'));

  const app = new Command();
  const release = app.command('release');
  registerReleaseRunStatusCommand(release, { ledgerRoot: () => ledger, debugDir: () => logs,
    checklist: () => ({ green: 3, yellow: 1, red: 0, done: 2 }),
    now: () => Date.parse('2026-11-09T02:00:00Z'),
    sweepCertificateMeasuredAt: () => Date.parse('2026-11-09T01:00:00Z') });
  const lines: string[] = [];
  const originalLog = console.log;
  console.log = (line?: unknown) => { lines.push(String(line ?? '')); };
  try { await app.parseAsync(['node', 'test', 'release', 'status', '0.3.7']); }
  finally { console.log = originalLog; }
  expect(lines.join('\n')).toContain('run newest');
  expect(lines.join('\n')).not.toContain('run aux');
  expect(lines.join('\n')).toContain('recheck 4/4');
  expect(lines.join('\n')).toContain('미덮임 2/10');
  expect(lines.join('\n')).toContain('residual 실행 1');
  expect(lines.join('\n')).toContain('sweep 증명서 나이 60m');
  expect(lines.join('\n')).toContain('ETA 30m');
  expect(lines.join('\n')).toContain('실패 introduced 2 / preexisting 1 / 미판정 1');
  expect(lines.join('\n')).toContain('분류 regression');
  expect(lines.join('\n')).toContain('다음 HITL approve export retry');
});

test('release status CLI reports no full run instead of promoting an auxiliary run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-status-no-full-'));
  roots.push(root);
  const ledger = join(root, 'ledger');
  const logs = join(root, 'logs');
  const runDir = join(ledger, 'graph-runs', 'release-loop');
  mkdirSync(runDir, { recursive: true });
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(runDir, 'aux.json'), JSON.stringify({ runId: 'aux', status: 'done', startedAt: '2026-11-09T01:00:00Z',
    input: { version: '0.3.7' }, nodes: [{ nodeId: 'rehearsal', startedAt: '2026-11-09T01:00:01Z' }] }));
  const app = new Command();
  registerReleaseRunStatusCommand(app.command('release'), { ledgerRoot: () => ledger, debugDir: () => logs,
    checklist: () => ({ green: 0, yellow: 0, red: 0, done: 0 }) });
  const lines: string[] = [];
  const originalLog = console.log;
  console.log = (line?: unknown) => { lines.push(String(line ?? '')); };
  try { await app.parseAsync(['node', 'test', 'release', 'status', '0.3.7']); }
  finally { console.log = originalLog; }
  expect(lines.join('\n')).toContain('run 없음');
  expect(lines.join('\n')).not.toContain('run aux');
  expect(lines.join('\n')).toContain('residual 실행 ?');
  expect(lines.join('\n')).toContain('실패 introduced ? / preexisting ? / 미판정 ?');
  expect(lines.join('\n')).toContain('ETA 미측정');
});

test('release status preserves a running release with no completed node records', () => {
  const run = { runId: '9fdb6534-3481-47ea-b428-a139152b2306', status: 'running', startedAt: '2026-11-17T19:42:08.912Z', input: { version: '0.3.28' }, currentNode: { nodeId: 'version-release', startedAt: '2026-11-17T19:42:08.912Z' }, nodes: [] };
  const checklist = { green: null, yellow: null, red: null, done: null };
  const output = renderReleaseRunStatus('0.3.28', [run], [], checklist, Date.parse('2026-11-17T19:43:08.912Z'));
  expect(output).toContain('run 9fdb6534-3481-47ea-b428-a139152b2306 · running · node version-release');
  expect(output).not.toContain('run 없음');
  const entry = { ...run, currentNode: { nodeId: 'traffic-prep' } };
  expect(renderReleaseRunStatus('0.3.28', [entry], [], checklist)).toContain('node traffic-prep');
  const entryComplete = { ...run, currentNode: { nodeId: 'cut-branch' }, nodes: [{ nodeId: 'traffic-prep', endedAt: '2026-11-17T19:42:09Z' }] };
  expect(renderReleaseRunStatus('0.3.28', [entryComplete], [], checklist)).toContain('run 9fdb6534');
  const auxiliary = { ...run, runId: 'aux', currentNode: { nodeId: 'rehearsal' } };
  expect(renderReleaseRunStatus('0.3.28', [auxiliary], [], checklist)).toContain('run 없음');
});

// RELEASE-STATUS-ONE-SOURCE synthetic E4:
// 1) Release manager graph cut-done + legacy absent or stale awaiting-approval reports cut state + source (and conflict when stale).
// 2) Graph absent, unreadable, or conflicting ledgers report 미확인/충돌 — never 미시작.
// 3) Legacy 0.3.34 awaiting-approval run is preserved byte-for-byte with RELEASE-ROCKET disposition (no auto-delete/publish).
test('synthetic E4: release status unifies release-graph cut state and legacy ledger without misreporting 미시작 or deleting 0.3.34 runs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-status-one-source-'));
  roots.push(root);
  const ledger = join(root, 'ledger');
  const logs = join(root, 'logs');
  mkdirSync(logs, { recursive: true });

  const runStatus = async (version: string) => {
    const app = new Command();
    registerReleaseRunStatusCommand(app.command('release'), {
      ledgerRoot: () => ledger,
      debugDir: () => logs,
      checklist: () => ({ green: 5, yellow: 0, red: 0, done: 5 }),
      now: () => Date.parse('2026-12-01T00:30:00Z'),
    });
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (line?: unknown) => { lines.push(String(line ?? '')); };
    try { await app.parseAsync(['node', 'test', 'release', 'status', version]); }
    finally { console.log = originalLog; }
    return lines.join('\n');
  };

  // Case 1: Graph absent & legacy absent -> 미확인(그래프 부재), NEVER 미시작.
  const absentOut = await runStatus('0.4.1');
  expect(absentOut).toContain('미확인(그래프 부재)');
  expect(absentOut).toContain('출처 release-graph 부재');
  expect(absentOut).not.toContain('미시작');

  // Case 2: Release manager graph cut done + legacy run absent -> cut state + release-graph source.
  const graphDir041 = join(ledger, 'release-graph', '0.4.1');
  mkdirSync(graphDir041, { recursive: true });
  writeFileSync(join(graphDir041, 'state.json'), JSON.stringify({
    version: '0.4.1',
    createdBy: 'release-rocket',
    createdAt: '2026-12-01T00:00:00Z',
    lastProgressAt: '2026-12-01T00:10:00Z',
    done: false,
    hardStop: null,
    steps: {
      cut: { status: 'done', endedAt: '2026-12-01T00:05:00Z' },
      publish: { status: 'pending' },
    },
  }));
  const cutOnlyOut = await runStatus('0.4.1');
  expect(cutOnlyOut).toContain('컷 완료(publish pending · cutAt 2026-12-01T00:05:00Z)');
  expect(cutOnlyOut).toContain('정본 release-graph(0.4.1/state.json · by release-rocket)');
  expect(cutOnlyOut).toContain('구 원장 없음');
  expect(cutOnlyOut).not.toContain('미시작');

  // Case 3: Same-version graph cut done + stale legacy awaiting-approval -> cut state + conflict + both sources + RELEASE-ROCKET disposition.
  const legacyDir = join(ledger, 'graph-runs', 'release-loop');
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(join(legacyDir, 'stale-041.json'), JSON.stringify({
    runId: 'stale-041',
    status: 'awaiting-approval',
    startedAt: '2026-11-30T10:00:00Z',
    input: { version: '0.4.1' },
    nodes: [{ nodeId: 'traffic-prep', startedAt: '2026-11-30T10:00:01Z', endedAt: '2026-11-30T10:00:02Z' }],
  }));
  const conflictOut = await runStatus('0.4.1');
  expect(conflictOut).toContain('컷 완료');
  expect(conflictOut).toContain('원장 충돌(구 원장 awaiting-approval)');
  expect(conflictOut).toContain('정본 release-graph(0.4.1/state.json · by release-rocket)');
  expect(conflictOut).toContain('구 원장 release-loop(run stale-041 · awaiting-approval)');
  expect(conflictOut).toContain('처분 담당 RELEASE-ROCKET');
  expect(conflictOut).toContain('자동 삭제·발행 금지');
  expect(conflictOut).not.toContain('미시작');

  // Case 4: Graph unreadable (corrupt JSON / version mismatch / missing state.json) -> 미확인 or 충돌, NEVER 미시작.
  const corruptDir = join(ledger, 'release-graph', '0.4.2');
  mkdirSync(corruptDir, { recursive: true });
  writeFileSync(join(corruptDir, 'state.json'), '{not valid json');
  const corruptOut = await runStatus('0.4.2');
  expect(corruptOut).toContain('미확인(그래프 읽기 실패)');
  expect(corruptOut).toContain('JSON 파싱 실패');
  expect(corruptOut).not.toContain('미시작');

  writeFileSync(join(corruptDir, 'state.json'), JSON.stringify({ version: '0.4.9', steps: { cut: { status: 'done' } } }));
  expect(readReleaseGraphSnapshot([ledger], '0.4.2')).toMatchObject({ kind: 'unreadable' });
  const mismatchOut = await runStatus('0.4.2');
  expect(mismatchOut).toContain('미확인(그래프 읽기 실패)');
  expect(mismatchOut).toContain('버전 불일치');
  expect(mismatchOut).not.toContain('미시작');

  writeFileSync(join(legacyDir, 'legacy-042.json'), JSON.stringify({
    runId: 'legacy-042',
    status: 'awaiting-approval',
    startedAt: '2026-11-30T11:00:00Z',
    input: { version: '0.4.2' },
    nodes: [{ nodeId: 'traffic-prep', startedAt: '2026-11-30T11:00:01Z' }],
  }));
  const unreadableConflictOut = await runStatus('0.4.2');
  expect(unreadableConflictOut).toContain('미확인/충돌(그래프 읽기 실패)');
  expect(unreadableConflictOut).toContain('원장 충돌');
  expect(unreadableConflictOut).toContain('처분 담당 RELEASE-ROCKET');
  expect(unreadableConflictOut).not.toContain('미시작');

  // Case 5: Legacy 0.3.34 awaiting-approval run is preserved untouched (no delete/mutation) with RELEASE-ROCKET disposition.
  const legacy0334Path = join(legacyDir, 'legacy-0334.json');
  const legacy0334Bytes = JSON.stringify({
    runId: 'legacy-0334',
    status: 'awaiting-approval',
    startedAt: '2026-11-23T20:32:32.703Z',
    input: { version: '0.3.34' },
    nodes: [{ nodeId: 'traffic-prep', startedAt: '2026-11-23T20:32:33Z', endedAt: '2026-11-23T20:32:35Z' }],
  });
  writeFileSync(legacy0334Path, legacy0334Bytes);
  const beforeMtime = statSync(legacy0334Path).mtimeMs;
  const out0334 = await runStatus('0.3.34');
  expect(out0334).toContain('미확인(그래프 부재 · 구 원장 awaiting-approval)');
  expect(out0334).toContain('구 원장 run legacy-0334(awaiting-approval) 보존');
  expect(out0334).toContain('자동 삭제·발행 금지');
  expect(out0334).toContain('처분 담당 RELEASE-ROCKET');
  expect(out0334).not.toContain('미시작');
  expect(existsSync(legacy0334Path)).toBe(true);
  expect(readFileSync(legacy0334Path, 'utf8')).toBe(legacy0334Bytes);
  expect(statSync(legacy0334Path).mtimeMs).toBe(beforeMtime);

  // Case 6: Unit verification of conflict when graph is pending while legacy claims done.
  const pendingVsDone = reconcileReleaseStatus(
    '0.4.3',
    {
      kind: 'found', path: join(ledger, 'release-graph', '0.4.3', 'state.json'), version: '0.4.3',
      done: false, hardStop: null, cutStatus: 'pending', cutAt: null, publishStatus: 'pending',
      runningStep: null, lastCompletedStep: null, activeStep: null,
      createdBy: 'release-rocket', createdAt: null, lastProgressAt: null,
    },
    { runId: 'legacy-done', status: 'done' },
  );
  expect(pendingVsDone.state).toBe('conflict');
  expect(pendingVsDone.conflict).toContain('원장 충돌');

  // Case 7 (REVIEW-1 #251604 / JUD #251609 regression): prior step done + cut/publish pending + no running step & no hardStop
  // MUST report pending (대기), NEVER running (진행 중).
  const graphDir044 = join(ledger, 'release-graph', '0.4.4');
  mkdirSync(graphDir044, { recursive: true });
  writeFileSync(join(graphDir044, 'state.json'), JSON.stringify({
    version: '0.4.4',
    createdBy: 'release-rocket',
    createdAt: '2026-12-01T01:00:00Z',
    lastProgressAt: '2026-12-01T01:05:00Z',
    done: false,
    hardStop: null,
    steps: {
      preflight: { status: 'done', endedAt: '2026-12-01T01:05:00Z' },
      cut: { status: 'pending' },
      publish: { status: 'pending' },
    },
  }));
  const snap044 = readReleaseGraphSnapshot([ledger], '0.4.4');
  expect(snap044).toMatchObject({
    kind: 'found',
    runningStep: null,
    activeStep: null,
    lastCompletedStep: 'preflight',
    cutStatus: 'pending',
  });
  const res044 = reconcileReleaseStatus('0.4.4', snap044, undefined);
  expect(res044.state).toBe('pending');
  expect(res044.label).toContain('그래프 대기(cut pending · 마지막 preflight)');
  expect(res044.label).not.toContain('진행 중');
  const out044 = await runStatus('0.4.4');
  expect(out044).toContain('그래프 대기(cut pending · 마지막 preflight)');
  expect(out044).not.toContain('진행 중');
});
