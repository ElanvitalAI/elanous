// RELEASE-LINE-0-4 verification:
// 1. Policy YAML (`packs/release-ops/policy.yaml`) transitions 0.3.40 -> 0.4.1 (and fails closed on bad rules).
// 2. Current-board flip after publishing 0.3.40 lands on 0.4.1.
// 3. Dedicated archive board names (`archive-0412`) are valid checklist boards while staying outside semver release/walk.
// 4. Release notes URL for 0.4.1 resolves to `/releases/0-4-1/`.
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import {
  checklistVersion,
  isArchiveBoardVersion,
  isChecklistBoardVersion,
  isReleaseVersion,
} from '../cli/release-checklist-read-cli.js';
import { releaseNotesPageUrl } from '../cli/release-cli.js';
import { pullBoards } from '../kit/work-pull/index.js';
import { addItem, listChecklist } from './checklist.js';
import { flipBoardAfterPublish, nextBoardVersion, readBoardRecord } from './current-board.js';
import * as features from './feature-store.js';
import { nextReleaseAfter } from './release-next.js';
import {
  parseReleaseLineTransitions,
  policyNextReleaseVersion,
  releasesBehind,
  releaseLineTransitions,
} from './release-line-policy.js';

const dirs: string[] = [];
afterEach(() => {
  resetElanousConfigDir();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('RELEASE-LINE-0-4 policy, board flip, archive-0412 board, and 0-4-1 notes path', () => {
  test('shipped release-ops policy transitions 0.3.40 -> 0.4.1 and fails closed on malformed rules', () => {
    expect(releaseLineTransitions()).toEqual([{ published: '0.3.40', next: '0.4.1' }, { published: '0.4.33', next: '0.5.1' }]);
    expect(policyNextReleaseVersion('0.3.40')).toBe('0.4.1');
    expect(policyNextReleaseVersion('0.4.1')).toBeNull();

    expect(() => parseReleaseLineTransitions('schemaVersion: 1\n')).toThrow('release policy missing releaseLine.transitions');
    expect(() => parseReleaseLineTransitions('releaseLine:\n  transitions:\n    - published: "0.4.1"\n      next: "0.3.40"\n'))
      .toThrow('invalid release line transition');
    expect(() => parseReleaseLineTransitions('releaseLine:\n  transitions:\n    - published: "0.3.40"\n      next: "0.4.1"\n    - published: "0.3.40"\n      next: "0.4.2"\n'))
      .toThrow('invalid release line transition');
  });

  test('January 2027 starts at 0.5.1: after 0.4.33 comes 0.5.1, then 0.5.2', () => {
    expect(nextReleaseAfter('0.4.33', { schedules: [{ version: '0.4.34' }] })).toEqual({ version: '0.5.1', source: 'policy' });
    expect(nextReleaseAfter('0.5.1', { schedules: [] })).toEqual({ version: '0.5.2', source: 'patch' });
    expect(nextBoardVersion('0.4.33')).toBe('0.5.1');
    expect(releaseNotesPageUrl('0.5.1')).toBe('https://docs.elanous.ai/releases/0-5-1/');
  });

  test('a declared jump is one release: what was worked on before it counts as the next one', () => {
    const v = (text: string) => text.split('.').map(Number) as [number, number, number];
    const behind = (have: string, want: string) => releasesBehind(v(have), v(want));
    expect(behind('0.4.33', '0.5.1')).toBe(1);
    expect(behind('0.4.34', '0.5.1')).toBe(0);
    expect(behind('0.4.34', '0.5.2')).toBe(1);
    expect(behind('0.4.33', '0.5.2')).toBe(2);
    expect(behind('0.5.2', '0.4.34')).toBe(-1);
    expect(behind('0.4.32', '0.4.33')).toBe(1);
    expect(behind('0.4.34', '0.6.1')).toBeNull();
  });

  test('current-board flips 0.3.40 -> 0.4.1 on publish and 0.4.1 release notes URL uses 0-4-1', () => {
    const root = mkdtempSync(join(tmpdir(), 'release-line-board-'));
    dirs.push(root);
    expect(nextBoardVersion('0.3.40')).toBe('0.4.1');
    const flip = flipBoardAfterPublish({
      published: '0.3.40',
      by: 'release-graph:0.3.40',
      ledgerRoot: root,
      now: new Date('2026-12-01T00:00:00.000Z'),
    });
    expect(flip).toMatchObject({
      kind: 'flipped',
      record: { current: '0.4.1', previous: '0.3.40', by: 'release-graph:0.3.40', seq: 1 },
    });
    expect(readBoardRecord(root)?.current).toBe('0.4.1');
    expect(releaseNotesPageUrl('0.4.1')).toBe('https://docs.elanous.ai/releases/0-4-1/');
  });

  test('archive-0412 is accepted as a checklist archive board, migrates cells out of 0.4.12, and is never walked', () => {
    const root = mkdtempSync(join(tmpdir(), 'release-line-archive-'));
    dirs.push(root);
    setElanousConfigDir(root, 'programmatic');

    expect(isArchiveBoardVersion('archive-0412')).toBe(true);
    expect(isChecklistBoardVersion('archive-0412')).toBe(true);
    expect(isReleaseVersion('archive-0412')).toBe(false);
    expect(checklistVersion('archive-0412', {})).toBe('archive-0412');
    expect(() => checklistVersion('archive-', {})).toThrow('체크리스트 판 또는 별칭이 아니다');
    expect(() => checklistVersion('ARCHIVE-0412', {})).toThrow('체크리스트 판 또는 별칭이 아니다');

    addItem('0.4.12', { id: 'OLD-ARCHIVE-1', title: 'legacy backlog item 1', priority: 'P2' });
    addItem('0.4.12', { id: 'OLD-ARCHIVE-2', title: 'legacy backlog item 2', priority: 'P2' });
    features.moveMany(
      ['OLD-ARCHIVE-1', 'OLD-ARCHIVE-2'],
      '0.4.12',
      'archive-0412',
      'OP',
      '0.4.1',
      '0.4.2-dev.0',
      'RELEASE-LINE-0-4: free 0.4.12 for the 12-12 release',
    );
    expect(listChecklist('0.4.12').items).toEqual([]);
    expect(listChecklist('archive-0412').items.map((item) => item.id)).toEqual(['OLD-ARCHIVE-1', 'OLD-ARCHIVE-2']);
    expect(pullBoards('0.4.11', ['0.4.11', '0.4.12', '0.4.13', 'archive-0412'], 2)).toEqual(['0.4.11', '0.4.12', '0.4.13']);
  });

type CapturedDebugEvent = { category: string; event: string; data?: unknown };

function withCapturedDebugEvents(fn: (events: CapturedDebugEvent[]) => void): void {
  const events: CapturedDebugEvent[] = [];
  const origLog = debug.log;
  debug.log = (category, event, data) => { events.push({ category, event, data }); };
  try {
    fn(events);
  } finally {
    debug.log = origLog;
  }
}

  test('failure path: policy YAML read failure stops next-version calculation and logs error', () => {
    const root = mkdtempSync(join(tmpdir(), 'release-line-missing-'));
    dirs.push(root);
    const missingPath = join(root, 'missing-policy.yaml');
    withCapturedDebugEvents((events) => {
      expect(() => policyNextReleaseVersion('0.3.40', missingPath)).toThrow();
      expect(events).toContainEqual({
        category: 'release.release-line-policy',
        event: 'read-failed',
        data: expect.objectContaining({ policyPath: missingPath, error: expect.any(String) }),
      });
    });
  });

  test('failure path: archive board rename write failure preserves 0.4.12 cells and logs error', () => {
    const root = mkdtempSync(join(tmpdir(), 'release-line-write-fail-'));
    dirs.push(root);
    setElanousConfigDir(root, 'programmatic');

    addItem('0.4.12', { id: 'OLD-ARCHIVE-1', title: 'legacy backlog item 1', priority: 'P2' });
    addItem('0.4.12', { id: 'OLD-ARCHIVE-2', title: 'legacy backlog item 2', priority: 'P2' });

    const db = new Database(join(root, 'release', 'features.sqlite'));
    db.run("CREATE TRIGGER reject_archive_rename BEFORE UPDATE OF version ON assignments WHEN NEW.version = 'archive-0412' AND OLD.feature_id = 'OLD-ARCHIVE-2' BEGIN SELECT RAISE(ABORT, 'injected archive rename failure'); END");
    db.close();

    withCapturedDebugEvents((events) => {
      expect(() =>
        features.moveMany(
          ['OLD-ARCHIVE-1', 'OLD-ARCHIVE-2'],
          '0.4.12',
          'archive-0412',
          'OP',
          '0.4.1',
          '0.4.2-dev.0',
          'RELEASE-LINE-0-4: inject archive write failure',
        ),
      ).toThrow('injected archive rename failure');
      expect(listChecklist('0.4.12').items.map((item) => item.id).sort()).toEqual(['OLD-ARCHIVE-1', 'OLD-ARCHIVE-2']);
      expect(listChecklist('archive-0412').items).toEqual([]);
      expect(events).toContainEqual({
        category: 'release.features',
        event: 'move-failed',
        data: expect.objectContaining({
          from: '0.4.12',
          to: 'archive-0412',
          count: 2,
          by: 'OP',
          error: expect.stringContaining('injected archive rename failure'),
        }),
      });
    });
  });
});
