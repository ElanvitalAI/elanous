import { describe, expect, test } from 'bun:test';
import {
  buildPrecheckEvidenceRecord,
  evaluateImplExistingPrecheck,
  formatPrecheckMarkdown,
  loadImplExistingPrecheckPolicy,
} from './index.js';

const BASE_NOW_MS = 1_800_000_000_000;

describe('IMPL-EXISTING-PRECHECK', () => {
  test('loads declarative YAML policy cleanly', () => {
    const policy = loadImplExistingPrecheckPolicy();
    expect(policy.schema).toBe(1);
    expect(policy.minKeywordLength).toBe(3);
    expect(policy.alreadyExistsScoreThreshold).toBe(10);
    expect(policy.partialScoreThreshold).toBe(2);
  });

  test('verdict is already_exists (이미 있음) when a merged PR matches the cell ID', () => {
    const report = evaluateImplExistingPrecheck({
      cellId: 'LLM-AUTO-FALLBACK',
      targetPaths: ['src/llm/fallback.ts'],
      keywords: ['auto-fallback', 'provider'],
      mergedPrs: [
        {
          number: 40112,
          title: 'feat(llm): LLM-AUTO-FALLBACK provider chain',
          state: 'merged',
          files: ['src/llm/fallback.ts'],
        },
      ],
      openPrs: [],
      codeHits: [
        {
          path: 'src/llm/fallback.ts',
          line: 12,
          snippet: 'export function selectFallbackProvider() {}',
        },
      ],
    });

    expect(report.verdict).toBe('already_exists');
    expect(report.verdictKo).toBe('이미 있음');
    expect(report.recommendedAction).toBe('verify_and_record_only');
    expect(report.reasons).toContain('merged_pr_exact_cell_match');
    expect(report.evidenceLine).toContain('verdict=이미 있음(already_exists)');
    expect(report.evidenceLine).toContain('merged=[#40112]');

    const record = buildPrecheckEvidenceRecord(report, BASE_NOW_MS);
    expect(record.canonicalDigest).toBe(report.canonicalDigest);
    expect(record.checkedAtMs).toBe(BASE_NOW_MS);

    const md = formatPrecheckMarkdown(report);
    expect(md).toContain('이미 있음');
    expect(md).toContain('#40112');
  });

  test('verdict is already_exists when main code matches both exact cell ID and target path', () => {
    const report = evaluateImplExistingPrecheck({
      cellId: 'MEMORY-BITEMPORAL',
      targetPaths: ['src/seat-memory/seat-memory.ts'],
      keywords: ['bitemporal'],
      mergedPrs: [],
      openPrs: [],
      codeHits: [
        {
          path: 'src/seat-memory/seat-memory.ts',
          line: 4,
          snippet: '// MEMORY-BITEMPORAL valid_at / recorded_at projection',
        },
      ],
    });

    expect(report.verdict).toBe('already_exists');
    expect(report.verdictKo).toBe('이미 있음');
    expect(report.recommendedAction).toBe('verify_and_record_only');
    expect(report.reasons).toContain('main_code_exact_cell_and_target_path');
  });

  test('verdict is partial (부분 있음) when an open PR already claims the cell ID', () => {
    const report = evaluateImplExistingPrecheck({
      cellId: 'SAMPLE-CELL-WIP',
      targetPaths: ['src/kit/sample-wip/index.ts'],
      keywords: ['sample-wip'],
      mergedPrs: [],
      openPrs: [
        {
          number: 41901,
          title: 'feat(kit): SAMPLE-CELL-WIP draft implementation',
          state: 'open',
          headRef: 'hand-alpha/sample-cell-wip',
          files: ['src/kit/sample-wip/index.ts'],
        },
      ],
      codeHits: [],
    });

    expect(report.verdict).toBe('partial');
    expect(report.verdictKo).toBe('부분 있음');
    expect(report.recommendedAction).toBe('extend_or_wire');
    expect(report.reasons).toContain('open_pr_exact_cell_match');
    expect(report.evidenceLine).toContain('open=[#41901]');
  });

  test('verdict is partial when target path already exists on main without exact cell ID', () => {
    const report = evaluateImplExistingPrecheck({
      cellId: 'HOST-METRIC-EXT',
      targetPaths: ['src/resource-ledger/resource-utilization.ts'],
      keywords: ['load15'],
      mergedPrs: [],
      openPrs: [],
      codeHits: [
        {
          path: 'src/resource-ledger/resource-utilization.ts',
          line: 48,
          snippet: 'const load15Percent = sample.load15Percent;',
        },
      ],
    });

    expect(report.verdict).toBe('partial');
    expect(report.verdictKo).toBe('부분 있음');
    expect(report.recommendedAction).toBe('extend_or_wire');
    expect(report.reasons).toContain('main_code_target_path_overlap');
  });

  test('verdict is none (없음) when no merged PR, open PR, or main code matches', () => {
    const report = evaluateImplExistingPrecheck({
      cellId: 'BRAND-NEW-CAPABILITY',
      targetPaths: ['src/kit/brand-new/index.ts'],
      keywords: ['brand-new-widget'],
      mergedPrs: [
        { number: 39000, title: 'chore: unrelated cleanup', state: 'merged' },
      ],
      openPrs: [
        { number: 41999, title: 'fix: other module', state: 'open' },
      ],
      codeHits: [
        { path: 'src/other/file.ts', line: 1, snippet: 'export const unrelated = true;' },
      ],
    });

    expect(report.verdict).toBe('none');
    expect(report.verdictKo).toBe('없음');
    expect(report.recommendedAction).toBe('implement_new');
    expect(report.reasons).toEqual(['no_existing_pr_or_main_code_match']);
    expect(report.evidenceLine).toContain('verdict=없음(none)');
  });

  test('produces deterministic canonicalDigest regardless of input ordering', () => {
    const a = evaluateImplExistingPrecheck({
      cellId: 'DETERMINISM-CHECK',
      targetPaths: ['src/b.ts', 'src/a.ts'],
      keywords: ['zebra', 'alpha'],
      mergedPrs: [
        { number: 20, title: 'feat: DETERMINISM-CHECK second', state: 'merged' },
        { number: 10, title: 'feat: DETERMINISM-CHECK first', state: 'merged' },
      ],
      openPrs: [],
      codeHits: [
        { path: 'src/b.ts', line: 20, snippet: '// DETERMINISM-CHECK' },
        { path: 'src/a.ts', line: 5, snippet: '// DETERMINISM-CHECK' },
      ],
    });
    const b = evaluateImplExistingPrecheck({
      cellId: 'DETERMINISM-CHECK',
      targetPaths: ['src/a.ts', 'src/b.ts'],
      keywords: ['alpha', 'zebra'],
      mergedPrs: [
        { number: 10, title: 'feat: DETERMINISM-CHECK first', state: 'merged' },
        { number: 20, title: 'feat: DETERMINISM-CHECK second', state: 'merged' },
      ],
      openPrs: [],
      codeHits: [
        { path: 'src/a.ts', line: 5, snippet: '// DETERMINISM-CHECK' },
        { path: 'src/b.ts', line: 20, snippet: '// DETERMINISM-CHECK' },
      ],
    });

    expect(a.canonicalDigest).toBe(b.canonicalDigest);
    expect(a.evidenceLine).toBe(b.evidenceLine);
  });
});
