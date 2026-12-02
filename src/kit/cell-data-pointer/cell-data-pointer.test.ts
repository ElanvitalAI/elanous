import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  extractDataPointer,
  formatDataPointerLine,
  pointerCoverageReport,
  simulateDataAccessHandRaises,
  validateCellDataPointer,
} from './index.js';
import { assignmentMailBody } from '../../seat/seat-assign.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, listChecklist, setItem, type ChecklistItem } from '../../release-loop/checklist.js';

const tempDirs: string[] = [];
afterEach(() => {
  resetElanousConfigDir();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('CELL-DATA-POINTER', () => {
  test('extracts explicit dataPointer first, infers from refs/doneProof/text, and warns before claim when missing', () => {
    const explicit = extractDataPointer({
      id: 'PTR-EXP',
      title: 'Explicit pointer cell',
      dataPointer: {
        paths: ['src/kit/cell-data-pointer/index.ts', 'docs/conductor/CONDUCTOR.md'],
        commands: ['bun test src/kit/cell-data-pointer/cell-data-pointer.test.ts'],
        note: 'Read kit first',
      },
    });
    expect(explicit.present).toBe(true);
    expect(explicit.source).toBe('explicit');
    expect(explicit.warning).toBeNull();
    const expLine = formatDataPointerLine(explicit);
    expect(expLine).toContain('📎 자료 포인터(explicit):');
    expect(expLine).toContain('src/kit/cell-data-pointer/index.ts');
    expect(expLine).toContain('bun test src/kit/cell-data-pointer/cell-data-pointer.test.ts');

    const inferred = extractDataPointer({
      id: 'PTR-INF',
      title: 'Inspect src/steward/space/work-next-cli.ts · 완료 경계 증거 명령: bun test src/steward/space/work-next.test.ts',
      refs: ['docs/conductor/CONDUCTOR.md'],
    });
    expect(inferred.present).toBe(true);
    expect(inferred.source).toBe('inferred');
    expect(inferred.paths).toContain('docs/conductor/CONDUCTOR.md');
    expect(inferred.paths).toContain('src/steward/space/work-next-cli.ts');
    expect(inferred.commands).toContain('bun test src/steward/space/work-next.test.ts');

    const missing = extractDataPointer({
      id: 'PTR-MISS',
      title: 'Vague task without any path or command',
    });
    expect(missing.present).toBe(false);
    expect(missing.source).toBe('none');
    expect(missing.warning).toContain('자료 포인터 없음(PTR-MISS)');
    expect(formatDataPointerLine(missing)).toContain('⚠ 자료 포인터 없음(PTR-MISS)');
  });

  test('checklist addItem and setItem persist and validate dataPointer and assignmentMailBody displays it up front', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cell-data-pointer-ledger-'));
    tempDirs.push(dir);
    setElanousConfigDir(dir);

    addItem('9.9.1', {
      id: 'DP-TEST-1',
      title: 'Cell with explicit data pointer',
      priority: 'P1',
      doneCriterion: 'E4 pass',
      doneProof: { universe: 'test', command: 'bun test src/kit/cell-data-pointer/cell-data-pointer.test.ts' },
      dataPointer: {
        paths: ['src/kit/cell-data-pointer/index.ts'],
        commands: ['eln work next --json'],
      },
    });
    const loaded = listChecklist('9.9.1').items.find((i) => i.id === 'DP-TEST-1')!;
    expect(loaded.dataPointer).toEqual({
      paths: ['src/kit/cell-data-pointer/index.ts'],
      commands: ['eln work next --json'],
    });

    const mail = assignmentMailBody({
      seat: 'HAND-AGY-3',
      item: loaded,
      version: '9.9.1',
      due: new Date('2026-12-02T06:00:00.000Z'),
      paths: ['src/kit/cell-data-pointer/index.ts'],
      writers: [],
      writerCheck: 'clean',
      pool: { hosts: [], scope: 'test', source: 'code-default' },
      actor: 'DSP',
    });
    expect(mail).toContain('📎 자료 포인터(explicit): 경로 src/kit/cell-data-pointer/index.ts · 명령 eln work next --json');

    // Clearing dataPointer via setItem removes it and surfaces pre-claim warning in card
    setItem('9.9.1', 'DP-TEST-1', { dataPointer: null, doneProof: null }, 'OP');
    const cleared = listChecklist('9.9.1').items.find((i) => i.id === 'DP-TEST-1')!;
    expect(cleared.dataPointer).toBeUndefined();
    const warnMail = assignmentMailBody({
      seat: 'HAND-AGY-3',
      item: { ...cleared, title: 'No path cell' } as ChecklistItem,
      version: '9.9.1',
      due: new Date('2026-12-02T06:00:00.000Z'),
      paths: [],
      writers: [],
      writerCheck: 'clean',
      pool: { hosts: [], scope: 'test', source: 'code-default' },
      actor: 'DSP',
    });
    expect(warnMail).toContain('⚠ 자료 포인터 없음(DP-TEST-1)');

    // Fail-closed validation rejects empty or malformed pointers
    expect(() => validateCellDataPointer({})).toThrow('at least one path or command');
    expect(() => validateCellDataPointer({ paths: ['ok\nnewline'] })).toThrow('single-line strings');
  });

  test('simulation confirms zero data-access hand-raises for pointer-equipped cells and tracks >=90% open coverage', () => {
    const openCells = Array.from({ length: 10 }, (_, idx) => (
      idx < 9
        ? {
            id: `OPEN-${idx + 1}`,
            status: 'yellow',
            title: `Task ${idx + 1}`,
            dataPointer: { paths: [`src/mod-${idx + 1}.ts`], commands: [`bun test src/mod-${idx + 1}.test.ts`] },
          }
        : {
            id: 'OPEN-10',
            status: 'yellow',
            title: 'Unpointed cell',
          }
    ));
    const report = pointerCoverageReport([
      ...openCells,
      { id: 'CLOSED-1', status: 'green', title: 'Already closed without pointer' },
    ]);
    expect(report).toEqual({
      total: 10,
      covered: 9,
      explicit: 9,
      inferred: 0,
      missing: ['OPEN-10'],
      coverageRatio: 0.9,
    });

    const sim = simulateDataAccessHandRaises(openCells);
    expect(sim.startedWithPointer).toBe(9);
    expect(sim.dataAccessHandRaisesWithPointer).toBe(0);
    expect(sim.startedWithoutPointer).toBe(1);
    expect(sim.preClaimWarnings).toHaveLength(1);
    expect(sim.preClaimWarnings[0]).toContain('OPEN-10');
  });
});
