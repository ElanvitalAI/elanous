import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { isReady, pairs, type Cell, type Hand } from '../../loop-agent/bodies/hand-steward.js';
import {
  applyTriage, countDuplicateWorkPairs, findDuplicateWorkPrs, livePrTriagePolicy,
  openPrsByCell, planPrCreateSupersede, prWorkFingerprint, triageRows,
  type TriageEffects, type TriagePr,
} from './index.js';

const NOW = Date.parse('2026-12-01T06:30:00Z');
const hx = (n: number) => `${String(n).padStart(6, '0')}${'a'.repeat(34)}`;

describe('DUP-PR-SAME-CELL-SUPERSEDE · work fingerprint and duplicate detection', () => {
  test('extracts cell and goal fingerprints from cell, body, title, and self-impl branch', () => {
    expect(prWorkFingerprint({ cell: { id: 'CELL-WRITER-LEASE' }, title: 'any' })).toEqual({
      kind: 'cell',
      id: 'CELL-WRITER-LEASE',
      key: 'cell:CELL-WRITER-LEASE',
    });
    expect(prWorkFingerprint({ title: 'fix: update', body: '칸: KPI-ORPHAN-LINK\n' })).toEqual({
      kind: 'cell',
      id: 'KPI-ORPHAN-LINK',
      key: 'cell:KPI-ORPHAN-LINK',
    });
    expect(prWorkFingerprint({ title: 'feat(nexus): cell writer lease (CELL-WRITER-LEASE)' })).toEqual({
      kind: 'cell',
      id: 'CELL-WRITER-LEASE',
      key: 'cell:CELL-WRITER-LEASE',
    });
    expect(prWorkFingerprint({ title: 'digest', body: 'goal: mail-route-digest\n' })).toEqual({
      kind: 'goal',
      id: 'mail-route-digest',
      key: 'goal:mail-route-digest',
    });
    expect(prWorkFingerprint({ title: 'digest', headRef: 'self-impl/mail-route-digest' })).toEqual({
      kind: 'goal',
      id: 'mail-route-digest',
      key: 'goal:mail-route-digest',
    });
    expect(prWorkFingerprint({ title: 'chore: polish docs' })).toBeNull();
  });

  test('findDuplicateWorkPrs keeps newest PR and marks older duplicates superseded (respecting keep labels)', () => {
    const prs = [
      { pr: 40537, title: 'self-impl mail route', headRef: 'self-impl/mail-route-digest' },
      { pr: 40551, title: 'self-impl mail route v2', headRef: 'self-impl/mail-route-digest' },
      { pr: 40954, title: 'feat: lease (CELL-WRITER-LEASE)', cell: { id: 'CELL-WRITER-LEASE' } },
      { pr: 41152, title: 'feat: lease v2 (CELL-WRITER-LEASE)', cell: { id: 'CELL-WRITER-LEASE' } },
      { pr: 40862, title: 'feat: decision card (MEM-BUS-DECISION)', labels: ['elanous:keep'] },
      { pr: 41194, title: 'feat: decision card v2 (MEM-BUS-DECISION)' },
    ];
    const groups = findDuplicateWorkPrs(prs);
    expect(groups).toHaveLength(3);
    expect(groups.find(g => g.id === 'mail-route-digest')).toMatchObject({ winner: 40551, superseded: [40537], kept: [] });
    expect(groups.find(g => g.id === 'CELL-WRITER-LEASE')).toMatchObject({ winner: 41152, superseded: [40954], kept: [] });
    expect(groups.find(g => g.id === 'MEM-BUS-DECISION')).toMatchObject({ winner: 41194, superseded: [], kept: [40862] });
    expect(countDuplicateWorkPairs(prs).pairs).toBe(2);
  });

  test('triageRows + applyTriage auto-closes older duplicate PRs while leaving winner alive -> 0 duplicate pairs', () => {
    const pol = livePrTriagePolicy()!;
    const mk = (o: Partial<TriagePr> & { pr: number }): TriagePr => ({
      head: hx(o.pr),
      base: 'main',
      draft: false,
      title: `pr ${o.pr}`,
      labels: [],
      headAt: { at: NOW - 60_000, source: 'pr-updated' },
      held: false,
      green: 'LIGHT_PASS_NOT_FULL_GATE',
      olderReceipt: false,
      redSteps: [],
      landRefusals: [],
      cell: null,
      ...o,
    });
    const openPrs: TriagePr[] = [
      mk({ pr: 40954, title: 'old lease (CELL-WRITER-LEASE)', cell: { id: 'CELL-WRITER-LEASE', status: 'yellow' } }),
      mk({ pr: 41152, title: 'new lease (CELL-WRITER-LEASE)', cell: { id: 'CELL-WRITER-LEASE', status: 'yellow' } }),
      mk({ pr: 40537, title: 'old goal', headRef: 'self-impl/mail-route-digest' }),
      mk({ pr: 40551, title: 'new goal', headRef: 'self-impl/mail-route-digest' }),
    ];

    expect(countDuplicateWorkPairs(openPrs, { keepLabels: pol.keepLabels }).pairs).toBe(2);
    const rows = triageRows(openPrs, pol, NOW);
    expect(rows.find(r => r.pr === 40954)).toMatchObject({ cls: 'close' });
    expect(rows.find(r => r.pr === 40954)?.why).toContain('#41152');
    expect(rows.find(r => r.pr === 41152)).toMatchObject({ cls: 'land' });
    expect(rows.find(r => r.pr === 40537)).toMatchObject({ cls: 'close' });
    expect(rows.find(r => r.pr === 40537)?.why).toContain('#40551');
    expect(rows.find(r => r.pr === 40551)).toMatchObject({ cls: 'land' });

    const closed: Array<{ pr: number; comment: string }> = [];
    const fx: TriageEffects = {
      ready: () => ({ ok: true }),
      close: (pr, comment) => { closed.push({ pr, comment }); return { ok: true }; },
      launchPregate: () => ({ ok: true, pid: 1 }),
      alive: () => false,
      incidents: () => ({ opened: [], open: 0 }),
    };
    applyTriage(rows, pol, fx, {}, new Date(NOW));
    expect(closed.map(c => c.pr).sort((a, b) => a - b)).toEqual([40537, 40954]);

    const closedSet = new Set(closed.map(c => c.pr));
    const remaining = openPrs.filter(p => !closedSet.has(p.pr));
    expect(countDuplicateWorkPairs(remaining, { keepLabels: pol.keepLabels }).pairs).toBe(0);
  });

  test('gh pr create injects Supersedes: #N and auto-closes older same-cell PR through governed door', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dup-gh-create-'));
    try {
      const govDir = join(dir, 'gh-governor');
      mkdirSync(govDir, { recursive: true });
      writeFileSync(join(govDir, 'open-prs-test_repo.json'), JSON.stringify({
        v: 1,
        slug: 'test/repo',
        fetchedAt: NOW,
        prs: [
          {
            number: 40954,
            headRefOid: hx(40954),
            headRefName: 'worker-a/cell-writer-lease',
            baseRefName: 'main',
            state: 'OPEN',
            title: 'feat(nexus): cell writer lease (CELL-WRITER-LEASE)',
            body: '칸: CELL-WRITER-LEASE\n',
            labels: [],
            files: [],
          },
        ],
      }));

      const logFile = join(dir, 'gh-calls.log');
      const fakeGh = join(dir, 'fake-gh.sh');
      writeFileSync(fakeGh, [
        '#!/bin/sh',
        `printf 'CALL:' >> "${logFile}"`,
        `for a in "$@"; do printf ' [%s]' "$a" >> "${logFile}"; done`,
        `printf '\\n' >> "${logFile}"`,
        'if [ "$1" = "pr" ] && [ "$2" = "create" ]; then',
        '  echo "https://github.com/acme/repo/pull/41152"',
        '  exit 0',
        'fi',
        'exit 0',
      ].join('\n'));
      chmodSync(fakeGh, 0o755);

      const bodyFile = join(dir, 'pr-body.md');
      writeFileSync(bodyFile, 'Summary for CELL-WRITER-LEASE\n\n칸: CELL-WRITER-LEASE\n작성: worker-b\n');

      // Pure planner check first
      const planned = planPrCreateSupersede(
        ['pr', 'create', '--head', 'worker-b/cell-writer-lease', '--title', 'feat(nexus): cell writer lease v2 (CELL-WRITER-LEASE)', '--body-file', bodyFile],
        [{ pr: 40954, title: 'feat(nexus): cell writer lease (CELL-WRITER-LEASE)', body: '칸: CELL-WRITER-LEASE\n', headRef: 'worker-a/cell-writer-lease' }],
      );
      expect(planned.injected).toBe(true);
      expect(planned.supersedes).toEqual([40954]);
      const idx = planned.args.indexOf('--body-file');
      expect(readFileSync(planned.args[idx + 1]!, 'utf8')).toContain('Supersedes: #40954');
      planned.cleanup();

      // End-to-end governed gh pr create -> creates #41152 and auto-closes #40954
      const res = runGhCliWithResult(
        ['pr', 'create', '--head', 'worker-b/cell-writer-lease', '--title', 'feat(nexus): cell writer lease v2 (CELL-WRITER-LEASE)', '--body-file', bodyFile],
        { bin: fakeGh, env: { ...process.env, ELANOUS_STATE_DIR: dir, ELANOUS_TRACK: 'worker-b' } },
      );
      expect(res.ok).toBe(true);
      const calls = readFileSync(logFile, 'utf8');
      expect(calls).toContain('[pr] [create]');
      expect(calls).toContain('[pr] [close] [40954] [--comment]');
      expect(calls).toContain('Superseded by #41152 (same cell: CELL-WRITER-LEASE)');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('DSP forbids assigning a second hand to a cell that already has an open PR', () => {
    const map = openPrsByCell(
      [{ pr: 40954, title: 'feat: lease (CELL-WRITER-LEASE)', body: '칸: CELL-WRITER-LEASE' }],
      new Set(['CELL-WRITER-LEASE', 'FRESH-CELL']),
    );
    expect(map.get('CELL-WRITER-LEASE')).toEqual([40954]);
    expect(map.get('FRESH-CELL')).toBeUndefined();

    const closed = new Set<string>();
    const cellWithOpenPr: Cell = {
      id: 'CELL-WRITER-LEASE',
      title: 'cell writer lease',
      status: 'yellow',
      priority: 'P0',
      paths: ['src/nexus/'],
      openPrs: map.get('CELL-WRITER-LEASE'),
    };
    const freshCell: Cell = {
      id: 'FRESH-CELL',
      title: 'fresh cell',
      status: 'yellow',
      priority: 'P1',
      paths: ['src/other/'],
    };
    expect(isReady(cellWithOpenPr, closed)).toBe(false);
    expect(isReady(freshCell, closed)).toBe(true);

    const hands: Hand[] = [{ seat: 'worker-a', state: 'idle', since: 100 }];
    const assigned = pairs(hands, [cellWithOpenPr, freshCell], {});
    expect(assigned.map(a => a.cell.id)).toEqual(['FRESH-CELL']);
  });
});
