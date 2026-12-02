// LOOP-LIST-BY-SUPERVISOR (0.4.2 P1) — unit + real SQLite integration tests for the SUP supervisor-tree view.
// Expectations are independent literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { accountability, type Accountability, type AgentDecl } from '../kit/supervisor-index/owners.js';
import type { LoopAgent } from './loop-agents.js';
import {
  buildSupervisorTree,
  supervisorListFailure,
  supervisorListLines,
  supervisorListRows,
  UNOWNED_GROUP_KEY,
} from './supervisor-list.js';
import { openTriggerRegistry, registerTrigger, type TriggerDecl } from '../loops/trigger-registry.js';
import { renderSupervisorLoopsScreen } from '../loops/trigger-cli.js';

const REPO = resolve(import.meta.dir, '../..');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (tag: string): string => { const d = mkdtempSync(join(tmpdir(), `suplist-${tag}-`)); dirs.push(d); return d; };

const trigDecl = (graphId: string, supervisor?: string): TriggerDecl => ({
  graphId,
  file: `graphs/triggers/${graphId}.yaml`,
  owner: 'OP',
  ...(supervisor ? { supervisor } : {}),
  cron: '*/15 * * * *',
  goal: { kind: 'file-mtime', path: `${graphId}.beat` },
  goalDeadlineMin: 15,
  maxAttempts: 1,
  backoffSec: [30],
  cutoverAfter: 0,
  staleAfterMin: 60,
});

describe('supervisor loop list — tree grouping, unowned red top, failure & empty states', () => {
  const agents: LoopAgent[] = [
    { id: 'g1', owner: 'OP', stage: 'live', lastStatus: 'done', lastAt: null },
    { id: 'g2', owner: 'OP', stage: 'live', lastStatus: 'exception', lastAt: null },
    { id: 'g3', owner: 'OP', stage: 'live', lastStatus: null, lastAt: null },
    { id: 'old', owner: 'OP', stage: 'retired', lastStatus: 'exception', lastAt: null },
  ];
  const decls: AgentDecl[] = [
    {
      id: 'boss',
      address: 'BOSS',
      trigger: 'boss-agent',
      kpis: ['throughput'],
      supervises: [
        { graph: 'g1', file: null, kpis: ['land_rate'] },
        { graph: 'g2', file: null, kpis: [] },
      ],
    },
  ];
  const ownership: Accountability = {
    agents: ['boss'],
    top: ['boss'],
    kpis: [],
    unownedKpis: [],
    duplicateOwnerKpis: [],
    unownedDetectors: ['g3'],
    detectors: [
      { graph: 'g1', file: 'g1.yaml', owner: 'boss', ok: true, why: 'supervises: g1' },
      { graph: 'g2', file: 'g2.yaml', owner: 'boss', ok: true, why: 'supervises: g2' },
      { graph: 'g3', file: 'g3.yaml', owner: 'boss', ok: false, why: 'invalid pairing' },
    ],
  };

  test('unowned rows appear FIRST in red («주인 없음»); collapsed supervisor carries KPI and aggregated status; retired excluded', () => {
    const { rows, summary } = buildSupervisorTree(agents, decls, ownership, new Set());
    expect(rows.map(r => r.key)).toEqual([UNOWNED_GROUP_KEY, 'boss']);
    expect(summary).toEqual({ supervisors: 1, totalLoops: 3, unowned: 1, errors: 1, readError: false, empty: false });
    expect(rows[0]?.kind).toBe('unowned');
    expect(rows[0]?.tone).toBe('error');
    expect(rows[0]?.label).toContain('주인 없음');
    expect(rows[0]?.label).toContain('1건');
    expect(rows[1]?.label).toContain('오류 1');
    expect(rows[1]?.label).toContain('throughput, land_rate');

    const coloured = supervisorListLines(rows, 0, 120, true, summary);
    expect(coloured[0]).toContain('감독 1 · 루프 3 · 주인 없음 1');
    expect(coloured[3]).toContain('\u001b[31m');
    expect(coloured[3]).toContain('주인 없음');
  });

  test('expanding a supervisor exposes only its child graphs as watchable rows', () => {
    const rows = supervisorListRows(agents, decls, ownership, new Set(['boss']));
    expect(rows.map(r => r.key)).toEqual([UNOWNED_GROUP_KEY, 'boss', 'graph:g1', 'graph:g2']);
    expect(rows[1]?.watch).toBeUndefined();
    expect(rows[2]?.watch).toBe('g1');
    expect(rows[2]?.parentKey).toBe('boss');
    expect(rows[3]?.watch).toBe('g2');
  });

  test('33 live graphs under 6 supervisors render as 6 collapsed supervisor rows (never 33 flat rows) with unowned 0', () => {
    const tops = ['guardian', 'hand-steward', 'judge-butler', 'release-rocket', 'run-doctor', 'train-manager'];
    const many: LoopAgent[] = Array.from({ length: 33 }, (_, i) => ({
      id: `graph-${i + 1}`,
      owner: 'OP',
      stage: 'live',
      lastStatus: 'done',
      lastAt: null,
    }));
    const manyDecls: AgentDecl[] = tops.map(id => ({
      id,
      address: id.toUpperCase(),
      trigger: `${id}-agent`,
      kpis: [`${id}_kpi`],
      supervises: [],
    }));
    const manyOwnership: Accountability = {
      agents: tops,
      top: tops,
      kpis: [],
      unownedKpis: [],
      duplicateOwnerKpis: [],
      unownedDetectors: [],
      detectors: many.map((a, i) => ({
        graph: a.id,
        file: `graphs/triggers/${a.id}.yaml`,
        owner: tops[i % 6]!,
        ok: true,
        why: `supervises: ${a.id}`,
      })),
    };

    const collapsed = buildSupervisorTree(many, manyDecls, manyOwnership, new Set());
    expect(collapsed.rows).toHaveLength(6);
    expect(collapsed.summary).toEqual({ supervisors: 6, totalLoops: 33, unowned: 0, errors: 0, readError: false, empty: false });
    expect(collapsed.rows.every(r => r.kind === 'supervisor' && r.expandable && r.tone === 'ok')).toBe(true);
    expect(collapsed.rows.every(r => r.label.includes('정상') && r.label.includes('KPI'))).toBe(true);

    const expanded = buildSupervisorTree(many, manyDecls, manyOwnership, new Set(tops));
    const watches = expanded.rows.flatMap(r => (r.watch ? [r.watch] : []));
    expect(watches).toHaveLength(33);
    expect(new Set(watches).size).toBe(33);
  });

  test('empty list and read failure are distinct; read failure is red and non-navigable', () => {
    const empty = buildSupervisorTree([], decls, ownership, new Set());
    expect(empty.rows).toEqual([]);
    expect(empty.summary).toEqual({ supervisors: 0, totalLoops: 0, unowned: 0, errors: 0, readError: false, empty: true });
    expect(supervisorListLines(empty.rows, 0, 80, false, empty.summary).join('\n')).toContain('감독 목록이 비어 있습니다');

    const fail = supervisorListFailure(new Error('sqlite corrupt'));
    expect(fail.summary.readError).toBe(true);
    expect(fail.rows[0]?.watch).toBeUndefined();
    const lines = supervisorListLines(fail.rows, 0, 80, true, fail.summary);
    expect(lines[0]).toContain('목록 읽기 실패');
    expect(lines[3]).toContain('\u001b[31m');
    expect(lines[3]).toContain('sqlite corrupt');
  });
});

describe('renderSupervisorLoopsScreen — real SQLite trigger registry + repo ownership', () => {
  test('empty DB → empty screen · corrupt DB → red failure · real shipped ownership has 0 unowned detectors', async () => {
    const stateEmpty = tmp('empty-db');
    const db = openTriggerRegistry(stateEmpty);
    db.close();
    const emptyOut = await renderSupervisorLoopsScreen({
      root: REPO,
      stateRoot: stateEmpty,
      expanded: new Set(),
      selected: 0,
      width: 100,
      height: 30,
      colour: false,
    });
    expect(emptyOut.summary.empty).toBe(true);
    expect(emptyOut.text).toContain('감독 목록이 비어 있습니다');

    // Corrupt SQLite file → red read failure on first screen (never silent empty)
    const stateCorrupt = tmp('corrupt-db');
    writeFileSync(join(stateCorrupt, 'graph-trigger-registry.db'), 'not-a-sqlite-db');
    const failOut = await renderSupervisorLoopsScreen({
      root: REPO,
      stateRoot: stateCorrupt,
      expanded: new Set(),
      selected: 0,
      width: 100,
      height: 30,
      colour: true,
    });
    expect(failOut.summary.readError).toBe(true);
    expect(failOut.text).toContain('\u001b[31m');
    expect(failOut.text).toContain('목록 읽기 실패');

    // Register shipped live detectors + 1 unowned synthetic trigger → shipped map cleanly, unowned rises to top in red
    const stateLive = tmp('live-db');
    const owned = accountability(REPO);
    expect(owned.unownedDetectors).toEqual([]);
    const liveDb = openTriggerRegistry(stateLive);
    try {
      for (const det of owned.detectors.slice(0, 6)) registerTrigger(liveDb, trigDecl(det.graph, det.owner ?? undefined));
      registerTrigger(liveDb, trigDecl('rogue-unowned-detector'));
    } finally {
      liveDb.close();
    }
    const liveOut = await renderSupervisorLoopsScreen({
      root: REPO,
      stateRoot: stateLive,
      expanded: new Set(),
      selected: 0,
      width: 120,
      height: 30,
      colour: true,
    });
    expect(liveOut.summary.unowned).toBe(1);
    expect(liveOut.rows[0]?.key).toBe(UNOWNED_GROUP_KEY);
    expect(liveOut.text).toContain('\u001b[31m');
    expect(liveOut.text).toContain('주인 없음');
    mkdirSync(join(stateLive, 'verified'), { recursive: true });
  });
});
