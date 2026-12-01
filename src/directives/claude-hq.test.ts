import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDirectivesCommands } from '../cli/directives-cli.js';
import { busBodySha256, busFile, busPost, readBus } from '../op-context-bus/bus.js';
import { DirectiveBusyError, DirectiveIndex, verifyCrownDirectiveRef } from './directive-index.js';

test('Claude HQ user conversation syncs three originals and search returns them; backfills old cursors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-hq-directives-'));
  const claudeRoot = join(root, 'claude'); mkdirSync(claudeRoot);
  const file = join(claudeRoot, 'op.jsonl');
  const texts = ['\u{1F451} 첫째 빠른 발행', '\u{1F451} 둘째 검사 완료', '\u{1F451} 셋째 결과 보고'];
  const common = { cwd: '/Users/me/elanous-hq/seats/OP', sessionId: 'op', timestamp: '2026-11-24T00:00:00Z' };
  const rows = [
    { ...common, type: 'user', message: { content: texts[0] } },
    { ...common, type: 'user', message: { content: [{ type: 'text', text: texts[1] }] } },
    { ...common, type: 'user', message: { content: texts[2] } },
    { ...common, type: 'assistant', message: { content: '\u{1F451} 응답 제외' } },
    { ...common, type: 'user', isSidechain: true, message: { content: '\u{1F451} 사이드체인 제외' } },
    { ...common, type: 'user', isMeta: true, message: { content: '\u{1F451} 메타 제외' } },
    { ...common, type: 'user', message: { content: [{ type: 'tool_result', content: '\u{1F451} 도구 제외' }] } },
    { ...common, type: 'user', cwd: '/tmp/unrelated', sessionId: 'other', message: { content: '\u{1F451} 다른 프로젝트 제외' } },
  ];
  const contents = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  writeFileSync(file, contents);
  const opts = { claudeRoot, stateDir: join(root, 'state'), codexRoot: join(root, 'codex'), grokRoot: join(root, 'grok'), surfaceDb: join(root, 'surface'), repoRoot: join(root, 'missing'), embed: null };
  const lines: string[] = [];
  const cli = new Command(); cli.exitOverride();
  registerDirectivesCommands(cli, opts, { log: value => lines.push(String(value)) });
  await cli.parseAsync(['node', 'eln', 'directives', 'sync', '--json']);
  const syncOutput = lines.pop()!;
  expect(JSON.parse(syncOutput).added).toBe(3);
  console.log(`시험 우주 directives sync --json: ${syncOutput}`);
  await cli.parseAsync(['node', 'eln', 'directives', 'search', '둘째', '--json']);
  const searchOutput = lines.pop()!;
  expect(JSON.parse(searchOutput).rows.map((row: { text: string }) => row.text)).toEqual([texts[1]]);
  console.log(`시험 우주 directives search 둘째 --json: ${searchOutput}`);
  const index = new DirectiveIndex(opts);
  try {
    expect(index.search('').map(row => row.text).sort()).toEqual(texts.sort());
    index.db.run("DELETE FROM directive_fts"); index.db.run('DELETE FROM directives');
    index.db.run("DELETE FROM metadata WHERE key='claudeHqRevision'");
    index.db.prepare('UPDATE positions SET offset=?, context=?, size=? WHERE source_file=?').run(Buffer.byteLength(contents), JSON.stringify({ lineNo: rows.length, sessionId: 'op', cwd: common.cwd, automatedCodex: false, sessionCwds: { op: common.cwd }, sessionAllowed: { op: false }, assistantCounts: {} }), Buffer.byteLength(contents), file);
    expect(index.sync().added).toBe(3);
    expect(index.search('첫째')[0]?.text).toBe(texts.find(t => t.includes('첫째'))!);
    expect(index.sync().added).toBe(0);
  } finally { index.close(); }
});

test('CROWN-RELAY-VERIFIABLE (1): verified human bus ceo-request indexes once, links rowid↔busId, 0 duplicates on redelivery, OP verifies on next turn', () => {
  const root = mkdtempSync(join(tmpdir(), 'crown-relay-bus-'));
  const stateDir = join(root, 'state');
  const humanText = '\u{1F451} 검증 가능한 지시 원장 파이프라인을 먼저 닫아라';
  const posted = busPost(stateDir, {
    type: 'ceo-request',
    from: 'CLAUDE-OP',
    source: 'claude-code',
    body: humanText,
    humanProvenance: { verified: true, actorKind: 'human', surface: 'claude-code', channel: 'claude-code', sessionId: 'human-op-1' },
  });
  expect(posted.kind).toBe('posted');
  if (posted.kind !== 'posted') throw new Error('expected posted');
  const busId = posted.entry.id;

  // Redelivering the exact same human utterance on a second surface creates an «also» row, not a second ceo-request.
  const redelivered = busPost(stateDir, {
    type: 'ceo-request',
    from: 'OP',
    source: 'telegram',
    body: humanText,
    humanProvenance: { verified: true, actorKind: 'human', surface: 'telegram', channel: 'telegram', sessionId: 'tg-1' },
  });
  expect(redelivered.kind).toBe('also');

  const idx = new DirectiveIndex({
    stateDir,
    claudeRoot: join(root, 'claude'),
    codexRoot: join(root, 'codex'),
    grokRoot: join(root, 'grok'),
    surfaceDb: join(root, 'surface'),
    repoRoot: join(root, 'missing'),
  });
  try {
    const first = idx.syncBus(stateDir);
    expect(first).toEqual({ indexed: 1, duplicate: 0, rejected: 0 });
    // Redelivery / re-sync produces 0 duplicates.
    const second = idx.syncBus(stateDir);
    expect(second).toEqual({ indexed: 0, duplicate: 1, rejected: 0 });
    expect(idx.count()).toBe(1);

    const busItem = readBus(stateDir).find(item => item.id === busId)!;
    const dup = idx.indexBusCrownDirective(busItem);
    expect(dup.status).toBe('duplicate');
    if (dup.status !== 'duplicate') throw new Error('expected duplicate');
    const rowid = dup.rowid;

    // Next-turn OP verification works by BOTH verified bus ID and integer ledger rowid.
    const byBus = verifyCrownDirectiveRef(busId, { stateDir });
    expect(byBus.ok).toBe(true);
    if (!byBus.ok) throw new Error('expected ok by busId');
    expect(byBus.rowid).toBe(rowid);
    expect(byBus.busId).toBe(busId);
    expect(byBus.text).toBe(humanText);
    expect(byBus.bodySha256).toBe(busBodySha256(humanText));
    expect(byBus.provenance?.verified).toBe(true);
    expect(byBus.provenance?.surface).toBe('claude-code');

    const byInt = verifyCrownDirectiveRef(String(rowid), { stateDir });
    expect(byInt.ok).toBe(true);
    if (!byInt.ok) throw new Error('expected ok by rowid');
    expect(byInt.rowid).toBe(rowid);
    expect(byInt.busId).toBe(busId);
    expect(byInt.text).toBe(humanText);
  } finally {
    idx.close();
  }
});

test('CROWN-RELAY-VERIFIABLE (2): ACP review, harness child, subagent & forged inputs yield 0 promotions; polluted rows quarantine in place (never deleted)', () => {
  const root = mkdtempSync(join(tmpdir(), 'crown-relay-pollute-'));
  const claudeRoot = join(root, 'claude'); mkdirSync(claudeRoot, { recursive: true });
  const stateDir = join(root, 'state');
  const workspaceDir = join(root, 'crown-ws');
  const file = join(claudeRoot, 'mixed.jsonl');
  const base = { cwd: workspaceDir, sessionId: 'mix', timestamp: '2026-11-30T10:00:00Z' };
  const rows = [
    { ...base, type: 'user', message: { content: '\u{1F451} 진짜 사람 지시 한 줄' } },
    { ...base, type: 'user', message: { content: 'You are reviewing an opened PR #41100 in elanous-agent. Check invariants.' } },
    { ...base, type: 'user', message: { content: 'Review PR #41101 and return verdict.' } },
    { ...base, type: 'user', message: { content: '[ACP-REVIEW] inspect diff' } },
    { ...base, type: 'user', isSubagent: true, agentId: 'sub-9', message: { content: '서브에이전트 자동 호출' } },
    { ...base, type: 'user', parentSessionId: 'parent-1', message: { content: '자식 세션 자동 프롬프트' } },
    { ...base, type: 'user', origin: 'harness', message: { content: '하니스 자식 자동 지시' } },
    { ...base, type: 'user', message: { content: '[HARNESS-CHILD] run gate' } },
    { ...base, type: 'user', from: { kind: 'agent' }, message: { content: '에이전트 발신 위조 지시' } },
  ];
  writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');

  const idx = new DirectiveIndex({
    stateDir,
    claudeRoot,
    codexRoot: join(root, 'codex'),
    grokRoot: join(root, 'grok'),
    surfaceDb: join(root, 'surface'),
    repoRoot: join(root, 'missing'),
    projectNames: ['crown-ws'],
  });
  try {
    const res = idx.sync();
    expect(res.added).toBe(1);
    expect(idx.count()).toBe(1);
    expect(idx.search('').map(r => r.text)).toEqual(['\u{1F451} 진짜 사람 지시 한 줄']);

    // Inject pre-existing polluted rows directly into directives.db to verify in-place quarantine without deletion.
    idx.db.prepare(`INSERT INTO directives(ts,agent,session_id,cwd,text,source_file,line_no)
      VALUES ('2026-11-29T00:00:00Z','claude-code','old-acp',?, ?, 'legacy-acp.jsonl', 1)`)
      .run(workspaceDir, 'You are reviewing an opened PR #39999. Produce PASS or FAIL.');
    const pollutedRowid = (idx.db.prepare("SELECT rowid FROM directives WHERE source_file='legacy-acp.jsonl'").get() as { rowid: number }).rowid;
    idx.db.prepare('INSERT INTO directive_fts(rowid,text) VALUES (?,?)').run(pollutedRowid, 'You are reviewing an opened PR #39999. Produce PASS or FAIL.');

    const q = idx.quarantinePollutedDirectives();
    expect(q.quarantined).toBe(1);
    expect(q.rowids).toEqual([pollutedRowid]);
    // Polluted row is NOT deleted — traceably preserved in quarantine, hidden from search/count, refused by verifier.
    const rawStillExists = idx.db.prepare(`SELECT d.rowid, m.quarantine_reason, m.quarantined_at
      FROM directives d INNER JOIN directive_crown_meta m ON m.directive_rowid = d.rowid
      WHERE d.rowid=?`).get(pollutedRowid) as {
      rowid: number; quarantine_reason: string | null; quarantined_at: string | null;
    } | null;
    expect(rawStillExists?.rowid).toBe(pollutedRowid);
    expect(rawStillExists?.quarantine_reason).toBe('acp-review-prompt');
    expect(Boolean(rawStillExists?.quarantined_at)).toBe(true);
    expect(idx.listQuarantined().map(r => r.rowid)).toEqual([pollutedRowid]);
    expect(idx.count()).toBe(1);
    expect(idx.search('reviewing')).toEqual([]);

    const denied = verifyCrownDirectiveRef(String(pollutedRowid), { stateDir });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.code).toBe('quarantined');
  } finally {
    idx.close();
  }
});

test('CROWN-RELAY-VERIFIABLE (3): SQLITE_BUSY injection retries boundedly and resumes with 0 loss and 0 duplicates', () => {
  const root = mkdtempSync(join(tmpdir(), 'crown-relay-busy-'));
  const stateDir = join(root, 'state');
  const p1 = busPost(stateDir, {
    type: 'ceo-request',
    from: 'CLAUDE-OP',
    source: 'claude-code',
    body: '\u{1F451} 락 재시도 첫 번째 지시',
    humanProvenance: { verified: true, actorKind: 'human', surface: 'claude-code', sessionId: 'busy-1' },
  });
  const p2 = busPost(stateDir, {
    type: 'ceo-request',
    from: 'CLAUDE-OP',
    source: 'claude-code',
    body: '\u{1F451} 락 소진 후 재개 두 번째 지시',
    humanProvenance: { verified: true, actorKind: 'human', surface: 'claude-code', sessionId: 'busy-2' },
  });
  if (p1.kind !== 'posted' || p2.kind !== 'posted') throw new Error('expected posted');
  const items = readBus(stateDir);
  const item1 = items.find(i => i.id === p1.entry.id)!;
  const item2 = items.find(i => i.id === p2.entry.id)!;

  const idx = new DirectiveIndex({ stateDir, repoRoot: join(root, 'missing') });
  try {
    // Transient SQLITE_BUSY on attempts 1 and 2 succeeds on attempt 3 with 0 loss / 0 duplicates.
    let transientCalls = 0;
    const r1 = idx.indexBusCrownDirective(item1, 'OP', {
      maxAttempts: 4,
      retryDelayMs: 0,
      busyInjector: (attempt) => {
        transientCalls = attempt;
        if (attempt < 3) {
          const err = new Error('SQLITE_BUSY: database is locked') as Error & { code: string };
          err.code = 'SQLITE_BUSY';
          throw err;
        }
      },
    });
    expect(transientCalls).toBe(3);
    expect(r1.status).toBe('indexed');

    // Persistent SQLITE_BUSY exhausts bounded retries and throws explicit retryable DirectiveBusyError.
    let busyCaught: unknown = null;
    try {
      idx.indexBusCrownDirective(item2, 'OP', {
        maxAttempts: 3,
        retryDelayMs: 0,
        busyInjector: () => {
          const err = new Error('SQLITE_BUSY: database is locked') as Error & { code: string };
          err.code = 'SQLITE_BUSY';
          throw err;
        },
      });
    } catch (error) {
      busyCaught = error;
    }
    expect(busyCaught).toBeInstanceOf(DirectiveBusyError);
    expect((busyCaught as DirectiveBusyError).code).toBe('SQLITE_BUSY_RETRY_EXHAUSTED');
    expect((busyCaught as DirectiveBusyError).retryable).toBe(true);
    expect((busyCaught as DirectiveBusyError).attempts).toBe(3);

    // Resuming after lock clears indexes item2 cleanly with 0 loss and 0 duplicates on item1.
    const resumed = idx.syncBus(stateDir);
    expect(resumed).toEqual({ indexed: 1, duplicate: 1, rejected: 0 });
    expect(idx.count()).toBe(2);
  } finally {
    idx.close();
  }
});

test('CROWN-RELAY-VERIFIABLE (4): unauthorized bus ID, seat-name-only claim, tampered body, and missing DB all fail closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'crown-relay-failclosed-'));
  const stateDir = join(root, 'state');

  // Missing DB fails closed.
  const noDb = verifyCrownDirectiveRef('b-missing-1', { stateDir });
  expect(noDb.ok).toBe(false);
  if (!noDb.ok) expect(noDb.code).toBe('db-missing');

  // Seat name OP alone (no verified humanProvenance) NEVER grants human crown authority.
  const unverified = busPost(stateDir, {
    type: 'ceo-request',
    from: 'OP',
    source: 'claude-code',
    body: '\u{1F451} 출처 증명 없는 위조 요청',
  });
  const statusPost = busPost(stateDir, {
    type: 'status',
    from: 'CLAUDE-OP',
    body: '상태 보고는 사람 지시가 아니다',
  });
  const legit = busPost(stateDir, {
    type: 'ceo-request',
    from: 'CLAUDE-OP',
    source: 'telegram',
    body: '\u{1F451} 정식 검증된 원문',
    humanProvenance: { verified: true, actorKind: 'human', surface: 'telegram', sessionId: 'tg-verified' },
  });
  if (unverified.kind !== 'posted' || statusPost.kind !== 'posted' || legit.kind !== 'posted') throw new Error('expected posted');

  const idx = new DirectiveIndex({ stateDir, repoRoot: join(root, 'missing') });
  try {
    const syncRes = idx.syncBus(stateDir);
    expect(syncRes).toEqual({ indexed: 1, duplicate: 0, rejected: 1 });
    expect(idx.count()).toBe(1);

    const vUnverified = verifyCrownDirectiveRef(unverified.entry.id, { stateDir });
    expect(vUnverified.ok).toBe(false);
    if (!vUnverified.ok) expect(vUnverified.code).toBe('unauthorized-bus-id');

    const vStatus = verifyCrownDirectiveRef(statusPost.entry.id, { stateDir });
    expect(vStatus.ok).toBe(false);
    if (!vStatus.ok) expect(vStatus.code).toBe('unauthorized-bus-id');

    const vUnknown = verifyCrownDirectiveRef('b-0000000000-ffffff', { stateDir });
    expect(vUnknown.ok).toBe(false);
    if (!vUnknown.ok) expect(vUnknown.code).toBe('unauthorized-bus-id');

    // Tamper the bus JSONL body after posting → verifier detects digest mismatch and fails closed.
    const file = busFile(stateDir);
    const tamperedContent = readFileSync(file, 'utf8').replace('\u{1F451} 정식 검증된 원문', '\u{1F451} 변조된 지시 원문');
    writeFileSync(file, tamperedContent);
    const vTampered = verifyCrownDirectiveRef(legit.entry.id, { stateDir });
    expect(vTampered.ok).toBe(false);
    if (!vTampered.ok) expect(vTampered.code).toBe('tampered');
  } finally {
    idx.close();
  }
});
