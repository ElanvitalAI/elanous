import { describe, expect, test } from 'bun:test';
import {
  extractOpenedFilePathsFromToolCall,
  minNeighborFilesPolicy,
  normalizeReviewFilePath,
  renderNeighborFilesStatus,
  renderNeighborFilesStatusFromRecord,
  summarizeNeighborFiles,
} from './review-context-neighbors.js';

describe('REVIEW-SHOWS-NEIGHBOR-FILES — review-context-neighbors', () => {
  test('minNeighborFilesPolicy reads the positive integer threshold from pr-review-prompt.yaml', () => {
    expect(minNeighborFilesPolicy()).toBe(6);
  });

  test('normalizeReviewFilePath strips cwd, ./, backslashes, and rejects escaping paths', () => {
    expect(normalizeReviewFilePath('./src/a.ts')).toBe('src/a.ts');
    expect(normalizeReviewFilePath('src\\b.ts')).toBe('src/b.ts');
    expect(normalizeReviewFilePath('/repo/src/c.ts', '/repo')).toBe('src/c.ts');
    expect(normalizeReviewFilePath('/outside/secret.ts', '/repo')).toBeNull();
    expect(normalizeReviewFilePath('../outside.ts')).toBeNull();
    expect(normalizeReviewFilePath('src/../changed.ts')).toBe('changed.ts');
    expect(normalizeReviewFilePath('src/../../outside.ts')).toBeNull();
    expect(normalizeReviewFilePath('')).toBeNull();
  });

  test('extractOpenedFilePathsFromToolCall extracts read-only tool paths and ignores edits, failures, and generic titles', () => {
    expect(extractOpenedFilePathsFromToolCall({
      kind: 'read',
      title: 'Read file',
      rawInput: { file_path: '/repo/src/neighbor.ts' },
    }, '/repo')).toEqual(['src/neighbor.ts']);

    expect(extractOpenedFilePathsFromToolCall({
      kind: 'search',
      locations: [{ path: 'src/caller.ts' }],
    }, '/repo')).toEqual(['src/caller.ts']);

    expect(extractOpenedFilePathsFromToolCall({
      kind: 'read',
      title: 'Read src/by-title.ts',
    }, '/repo')).toEqual(['src/by-title.ts']);

    expect(extractOpenedFilePathsFromToolCall({
      kind: 'read',
      title: 'Read file',
    }, '/repo')).toEqual([]);

    expect(extractOpenedFilePathsFromToolCall({
      kind: 'edit',
      title: 'Edit file',
      rawInput: { file_path: 'src/edited.ts' },
    }, '/repo')).toEqual([]);

    expect(extractOpenedFilePathsFromToolCall({
      kind: 'read',
      status: 'failed',
      rawInput: { file_path: 'src/missing.ts' },
    }, '/repo')).toEqual([]);
  });

  test('summarizeNeighborFiles excludes changedFiles, deduplicates, and marks shallowReview only on passing reviews below policy min', () => {
    // 4 neighbors (#50750 shallow pass) -> shallowReview: true
    const shallow = summarizeNeighborFiles({
      openedFiles: ['src/changed.ts', 'src/n1.ts', 'src/n1.ts', 'src/n2.ts', 'src/n3.ts', 'src/n4.ts'],
      changedFiles: ['src/changed.ts'],
      verdict: 'pass',
      reviewed: true,
    });
    expect(shallow).toEqual({
      neighborFilesCount: 4,
      neighborFiles: ['src/n1.ts', 'src/n2.ts', 'src/n3.ts', 'src/n4.ts'],
      neighborFilesPolicyMin: 6,
      shallowReview: true,
    });

    // 9 neighbors (#50750 deep pass) -> shallowReview: false
    const deep = summarizeNeighborFiles({
      openedFiles: ['n1.ts', 'n2.ts', 'n3.ts', 'n4.ts', 'n5.ts', 'n6.ts', 'n7.ts', 'n8.ts', 'n9.ts'],
      changedFiles: ['src/changed.ts'],
      verdict: 'pass',
      reviewed: true,
    });
    expect(deep.neighborFilesCount).toBe(9);
    expect(deep.shallowReview).toBe(false);

    // 0 neighbors on fail or unreviewed -> shallowReview: false
    expect(summarizeNeighborFiles({
      openedFiles: [],
      changedFiles: ['src/changed.ts'],
      verdict: 'fail',
      reviewed: true,
    }).shallowReview).toBe(false);
    expect(summarizeNeighborFiles({
      openedFiles: [],
      changedFiles: ['src/changed.ts'],
      verdict: 'pass',
      reviewed: false,
    }).shallowReview).toBe(false);
  });

  test('renderNeighborFilesStatus and renderNeighborFilesStatusFromRecord format count, names, and shallow review marker', () => {
    const shallowLine = renderNeighborFilesStatus({
      neighborFilesCount: 4,
      neighborFiles: ['a.ts', 'b.ts', 'c.ts', 'd.ts'],
      neighborFilesPolicyMin: 6,
      shallowReview: true,
    });
    expect(shallowLine).toBe('Neighbor files opened outside diff: 4 (a.ts, b.ts, c.ts, d.ts) — shallow review (opened 4 < policy min 6)');

    const deepLine = renderNeighborFilesStatusFromRecord({
      neighborFilesCount: 6,
      neighborFiles: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'],
      neighborFilesPolicyMin: 6,
      shallowReview: false,
    });
    expect(deepLine).toBe('Neighbor files opened outside diff: 6 (a.ts, b.ts, c.ts, d.ts, e.ts, f.ts)');
  });
});
