// E4 sim · DESKTOP-CROSS-PROJECT-MEMORY (DESKTOP-APP §9.3 · 0.4.5 P0):
//   1. Read-only ingestion of Codex (~/.codex/sessions) and Claude (~/.claude/projects) JSONL transcripts
//      including Windows C:\... <-> WSL /mnt/c/... path bridging (source JSONL files untouched byte-for-byte).
//   2. Cross-project proposal card generation: Project A decision/failure/artifact matches Project B context
//      and emits persisted proposal card(s) with explicit provenance link back to Project A (0 self-proposals).
//   3. Failure & edge paths: malformed JSONL lines skipped safely, unreadable file (EACCES) fail-open,
//      unrelated context produces 0 cards, invalid limit fails closed, repeated runs deduplicate cleanly.
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  generateCrossProjectProposals,
  ingestExternalCliSessions,
  listCrossProjectProposals,
  loadProjectMemories,
  normalizeProjectPath,
} from './cross-project-memory.js';

const roots: string[] = [];
const restoreModes: Array<{ path: string; mode: number }> = [];

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const item of restoreModes.splice(0).reverse()) {
    try { chmodSync(item.path, item.mode); } catch { /* removed */ }
  }
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('DESKTOP-CROSS-PROJECT-MEMORY — read-only CLI ingestion & cross-project proposal cards', () => {
  test('1. normalizes Windows and WSL paths onto one canonical project key', () => {
    const win = normalizeProjectPath('C:\\Users\\demo\\work\\proj-invoice\\');
    const wsl = normalizeProjectPath('/mnt/c/Users/demo/work/proj-invoice');
    expect(win.key).toBe('/mnt/c/users/demo/work/proj-invoice');
    expect(wsl.key).toBe(win.key);
    expect(win.name).toBe('proj-invoice');
    expect(wsl.name).toBe('proj-invoice');
  });

  test('2. ingests Codex + Claude JSONLs strictly read-only and emits Project A -> Project B proposal card with evidence link', () => {
    const root = scratch('cross-proj-mem-');
    const stateRoot = join(root, 'state');
    const codexSessions = join(root, '.codex', 'sessions', '2026', '12', '01');
    const claudeProjA = join(root, '.claude', 'projects', '-mnt-c-work-proj-invoice');
    const claudeProjB = join(root, '.claude', 'projects', '-mnt-c-work-proj-erp');
    mkdirSync(codexSessions, { recursive: true });
    mkdirSync(claudeProjA, { recursive: true });
    mkdirSync(claudeProjB, { recursive: true });

    // Project A (Codex on Windows path): learned a critical failure about CP949 CSV Excel BOM encoding
    const codexFile = join(codexSessions, 'codex-inv-001.jsonl');
    const codexRaw = [
      JSON.stringify({ type: 'session_meta', timestamp: '2026-12-01T01:00:00.000Z', payload: { id: 'codex-inv-001', cwd: 'C:\\work\\proj-invoice' } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-01T01:01:00.000Z', payload: { role: 'user', content: [{ type: 'input_text', text: '엑셀 payroll CSV 한글 깨짐 원인 확인' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-01T01:02:00.000Z', payload: { role: 'assistant', content: [{ type: 'output_text', text: '실패 원인 확정: Windows Excel에서 UTF-8 BOM 없이 payroll CSV 내보내면 한글이 깨짐 — UTF-8-SIG(BOM) 헤더를 필수로 넣기로 결정함.' }] } }),
    ].join('\n') + '\n';
    writeFileSync(codexFile, codexRaw);

    // Project A (Claude on WSL path): reusable decision + artifact
    const claudeAFile = join(claudeProjA, 'claude-inv-002.jsonl');
    const claudeARaw = [
      JSON.stringify({ type: 'user', sessionId: 'claude-inv-002', cwd: '/mnt/c/work/proj-invoice', timestamp: '2026-12-01T02:00:00.000Z', message: { role: 'user', content: '세금계산서 PDF 생성 템플릿 정리해줘' } }),
      JSON.stringify({ type: 'assistant', sessionId: 'claude-inv-002', cwd: '/mnt/c/work/proj-invoice', timestamp: '2026-12-01T02:01:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '산출물 생성 완료: pdf-invoice-template.ts와 세금계산서 합계 검증 스키마를 표준으로 채택함.' }] } }),
    ].join('\n') + '\n';
    writeFileSync(claudeAFile, claudeARaw);

    // Project B (own session in Claude): must NOT self-propose back to Project B
    const claudeBFile = join(claudeProjB, 'claude-erp-001.jsonl');
    const claudeBRaw = [
      JSON.stringify({ type: 'user', sessionId: 'claude-erp-001', cwd: '/mnt/c/work/proj-erp', timestamp: '2026-12-01T03:00:00.000Z', message: { role: 'user', content: 'ERP 급여 CSV 다운로드 기능 시작' } }),
      JSON.stringify({ type: 'assistant', sessionId: 'claude-erp-001', cwd: '/mnt/c/work/proj-erp', timestamp: '2026-12-01T03:01:00.000Z', message: { role: 'assistant', content: '결정: ERP payroll CSV 내보내기 API 초안 작성 중.' } }),
    ].join('\n') + '\n';
    writeFileSync(claudeBFile, claudeBRaw);

    // Step 1: Read-only ingest
    const ingest1 = ingestExternalCliSessions(stateRoot, {
      codexRoots: [join(root, '.codex', 'sessions')],
      claudeRoots: [join(root, '.claude', 'projects')],
      now: new Date('2026-12-01T04:00:00.000Z'),
    });
    expect(ingest1.discovered).toBe(3);
    expect(ingest1.ingested).toBe(3);
    expect(ingest1.updated).toBe(0);
    expect(ingest1.skippedMalformedLines).toBe(0);
    expect(ingest1.skippedUnreadableFiles).toEqual([]);

    // Source JSONLs strictly untouched (read-only guarantee)
    expect(readFileSync(codexFile, 'utf8')).toBe(codexRaw);
    expect(readFileSync(claudeAFile, 'utf8')).toBe(claudeARaw);
    expect(readFileSync(claudeBFile, 'utf8')).toBe(claudeBRaw);

    // Both Windows Codex and WSL Claude sessions share the exact same canonical project key for proj-invoice
    const stored = loadProjectMemories(stateRoot);
    expect(stored.length).toBe(3);
    const projAMems = stored.filter((m) => m.projectKey === '/mnt/c/work/proj-invoice');
    expect(projAMems.length).toBe(2);

    // Idempotent second ingest updates 3, adds 0 duplicates
    const ingest2 = ingestExternalCliSessions(stateRoot, {
      codexRoots: [join(root, '.codex', 'sessions')],
      claudeRoots: [join(root, '.claude', 'projects')],
      now: new Date('2026-12-01T04:05:00.000Z'),
    });
    expect(ingest2.ingested).toBe(0);
    expect(ingest2.updated).toBe(3);
    expect(loadProjectMemories(stateRoot).length).toBe(3);

    // Step 2: Generate cross-project proposal card for Project B (`proj-erp`) grounded in Project A (`proj-invoice`)
    const cards = generateCrossProjectProposals({
      stateRoot,
      targetProjectPath: 'C:\\work\\proj-erp',
      contextText: 'Windows Excel에서 payroll CSV 내보내기 시 한글 인코딩이 깨지지 않게 처리해야 함',
      now: new Date('2026-12-01T04:10:00.000Z'),
    });
    expect(cards.length).toBe(1);
    const card = cards[0]!;
    expect(card.sourceProject.name).toBe('proj-invoice');
    expect(card.targetProject.name).toBe('proj-erp');
    expect(card.category).toBe('failure');
    expect(card.matchedTerms.includes('payroll')).toBe(true);
    expect(card.matchedTerms.includes('csv')).toBe(true);
    expect(card.evidence.source).toBe('codex');
    expect(card.evidence.sessionId).toBe('codex-inv-001');
    expect(card.evidence.sessionFile).toBe(codexFile);
    expect(card.evidence.link.startsWith('session://codex/proj-invoice/codex-inv-001?file=')).toBe(true);
    expect(card.evidence.excerpt).toContain('UTF-8-SIG(BOM)');

    // Persisted proposal ledger returns the card and deduplicates on repeated generation
    expect(listCrossProjectProposals(stateRoot, '/mnt/c/work/proj-erp').length).toBe(1);
    generateCrossProjectProposals({
      stateRoot,
      targetProjectPath: '/mnt/c/work/proj-erp',
      contextText: 'Windows Excel에서 payroll CSV 내보내기 시 한글 인코딩이 깨지지 않게 처리해야 함',
      now: new Date('2026-12-01T04:15:00.000Z'),
    });
    expect(listCrossProjectProposals(stateRoot, '/mnt/c/work/proj-erp').length).toBe(1);
  });

  test('3. failure paths: malformed JSONL lines, EACCES unreadable file, unrelated context, and invalid limit', () => {
    const root = scratch('cross-proj-fail-');
    const stateRoot = join(root, 'state');
    const codexDir = join(root, '.codex', 'sessions');
    mkdirSync(codexDir, { recursive: true });

    // File with 2 malformed lines + 1 valid highlight
    const partialFile = join(codexDir, 'partial.jsonl');
    writeFileSync(partialFile, [
      '{not-valid-json',
      JSON.stringify({ type: 'session_meta', payload: { id: 'partial-1', cwd: '/work/proj-alpha' } }),
      '42',
      JSON.stringify({ type: 'response_item', payload: { role: 'assistant', content: '결정: Redis 캐시 TTL 정책을 표준화함.' } }),
    ].join('\n') + '\n');

    // Unreadable file (EACCES)
    const unreadableFile = join(codexDir, 'locked.jsonl');
    writeFileSync(unreadableFile, '{"type":"session_meta"}\n');
    chmodSync(unreadableFile, 0o000);
    restoreModes.push({ path: unreadableFile, mode: 0o600 });

    const res = ingestExternalCliSessions(stateRoot, { codexRoots: [codexDir], claudeRoots: [] });
    expect(res.discovered).toBe(2);
    expect(res.ingested).toBe(1);
    expect(res.skippedMalformedLines).toBe(2);
    expect(res.skippedUnreadableFiles).toEqual([unreadableFile]);

    // Unrelated context returns 0 cards
    const none = generateCrossProjectProposals({
      stateRoot,
      targetProjectPath: '/work/proj-beta',
      contextText: 'quantum entanglement astrophysics',
    });
    expect(none).toEqual([]);

    // Invalid limit fails closed
    const invalidCount = Number('0');
    expect(() => generateCrossProjectProposals({
      stateRoot,
      targetProjectPath: '/work/proj-beta',
      contextText: 'Redis 캐시 TTL',
      limit: invalidCount,
    })).toThrow('limit must be a positive integer');
  });
});
