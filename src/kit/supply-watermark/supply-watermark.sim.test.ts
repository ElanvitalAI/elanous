import { addHold } from '../../hold-ledger/hold-ledger.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSupplyWatermark } from './live.js';
import { supplyHome } from './kpi.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';
import { liveDeps, readLedger } from '../fleet-conductor/graph-nodes.js';
import { parseGoalsText } from '../../cli/fleet-cli.js';
import { parseGoalContract } from '../../self-implement/goal-contract-fields.js';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';
import { describe, expect, test } from 'bun:test';
import { extractOpenPrCellIds, loadWatermarkPolicy, selectGoals, selectGoalsAcrossBoards, supplyTick } from './index.js';
import type { ChecklistItem } from '../../release-loop/checklist.js';

const policy = loadWatermarkPolicy();
const cell = (id: string, priority: 'P0' | 'P1', path: string): ChecklistItem => ({
  id, title: id, priority, status: 'yellow', dataPointer: { paths: [path] },
  doneCriterion: '제품 진입점이 동작한다', updatedAt: '', updatedBy: 'BRD',
});

describe('DSP/SUPPLY-LOW-WATERMARK', () => {
  const scene = (queue: number, batches: number, cells: ChecklistItem[]) => {
    const fired: string[][] = [];
    const sent: string[] = [];
    const result = supplyTick({ queue, batches, pregate: 2, hands: 1 }, policy, {
      goals: () => selectGoals(cells, '0.4.9', ['src/hot.ts'], id => id === 'RESERVED', policy.batch_cells),
      place: goals => {
        fired.push(goals.map(g => g.cell));
        expect(parseGoalsText(JSON.stringify(goals)).map(g => g.cellId)).toEqual(goals.map(g => g.cell));
        expect(parseGoalContract(goals[0]!.goal)?.doneLines).toHaveLength(1);
        return { host: 'idle-host', detail: 'accepted' };
      },
      exhaust: () => { sent.push(policy.exhaustion_to); },
    });
    return { result, fired, sent };
  };
  test('QUEUE-10 fires one batch in priority order after exclusions', () => {
    const s = scene(10, 1, [cell('LOW', 'P1', 'src/b.ts'), cell('HOT', 'P0', 'src/hot.ts'),
      cell('RESERVED', 'P0', 'src/c.ts'), { ...cell('HIGH', 'P0', 'src/a.ts'), dataPointer: {}, body: '수정 경로 src/a.ts.' }, cell('OVERLAP', 'P0', 'src/a.ts')]);
    expect(s.fired).toEqual([['HIGH', 'LOW']]);
    expect(s.result).toMatchObject({ status: 'fired', count: 2, host: 'idle-host' });
    expect(s.sent).toEqual([]);
  });
  test('QUEUE-50 with an active batch does not fire', () => {
    const s = scene(50, 1, [cell('HIGH', 'P0', 'src/a.ts')]);
    expect(s.result.status).toBe('above-watermark');
    expect(s.fired).toEqual([]);
  });
  test('EMPTY-CANDIDATES signals BRD without firing', () => {
    const s = scene(10, 0, []);
    expect(s.result.status).toBe('exhausted');
    expect(s.fired).toEqual([]);
    expect(s.sent).toEqual(['BRD']);
  });
  test('ZERO-BATCHES fires above the queue threshold', () => {
    expect(scene(50, 0, [cell('HIGH', 'P0', 'src/a.ts')]).fired).toEqual([['HIGH']]);
  });
});

test('DSP/SUPPLY-LOW-WATERMARK hands cells to conductor ledger, dedupes live cells, and respects holds and lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsp-supply-'));
  try {
    const now = new Date('2026-12-08T00:00:00Z');
    const snapshot = join(root, loadPipelineCheckPolicy().run.stateDir);
    mkdirSync(snapshot, { recursive: true });
    const emptyHost = { host: 'idle-host', batches: 0, capsules: 0 }; // 출처: R-TST35 · synthetic observed counts
    writeFileSync(join(snapshot, 'last.json'), JSON.stringify({ facts: {
      at: now.toISOString(), measures: { placed_batches: 0, pregate_waiting: 1 },
      idleHosts: [emptyHost.host], hosts: [emptyHost],
    } }));
    const q = join(root, 'land-graph', 'train');
    mkdirSync(q, { recursive: true });
    writeFileSync(join(q, 'hq-lane.queue'), '1|p0\n');
    const actual = liveDeps({ input: { vars: { stateRoot: root } } });
    const mailKeys: string[] = [];
    let directLaunches = 0;
    addHold(root, { owner: 'OP', by: 'OP', cells: ['HELD'], reason: 'synthetic hold', unlock: 'release' }, { now, fact: null });
    const cells = [cell('A-PATH-UNDER-HOLD', 'P0', 'src/held/x.ts'), cell('HELD', 'P1', 'src/held'),
      cell('HIGH', 'P0', 'src/a.ts'), cell('OVERLAP', 'P1', 'src/a.ts')];
    let version = '0.4.9';
    const world = {
      now: () => now,
      census: async () => ({ sourceErrors: [], kpi: { working: 0, byHost: {} } }),
      version: () => version,
      checklist: () => ({ items: cells }),
      pick: () => ({ host: 'idle-host' }),
      brain: () => ({ ok: true as const }),
      conductor: () => ({ ...actual, ports: { ...actual.ports,
        hosts: () => ['idle-host'], preemptible: () => false,
        accountPin: () => ({ account: 'codex-test', why: 'synthetic brain' }),
        readBatch: () => null,
        prView: () => ({ state: 'OPEN', isDraft: false, head: 'synthetic' }),
        mail: (key: string) => { mailKeys.push(key); return true; },
        launch: () => { directLaunches++; return { ok: true, detail: 'should not be called directly' }; },
      } }),
    } as unknown as Parameters<typeof runSupplyWatermark>[1];

    // Held conductor.lock defers without writing.
    mkdirSync(actual.dir, { recursive: true });
    writeFileSync(join(actual.dir, 'conductor.lock'), JSON.stringify({ run: 'other-run', at: now.toISOString() }));
    expect(await runSupplyWatermark(root, world)).toContain('deferred');
    expect(readLedger(actual).goals.HIGH).toBeUndefined();
    rmSync(join(actual.dir, 'conductor.lock'), { force: true });

    // First tick registers HIGH as written in the conductor ledger without calling launch directly.
    expect(await runSupplyWatermark(root, world)).toContain('fired');
    expect(directLaunches).toBe(0);
    expect(readLedger(actual).goals.HIGH?.status).toBe('written');
    expect(readLedger(actual).goals.OVERLAP).toBeUndefined();

    // Second tick dedupes HIGH (and path-overlapping OVERLAP) against the conductor ledger.
    expect(await runSupplyWatermark(root, world)).toContain('exhausted');
    now.setUTCHours(1);
    expect(await runSupplyWatermark(root, world)).toContain('exhausted');
    const fires = readFileSync(join(supplyHome(root), 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map(line => JSON.parse(line)).filter(row => row.event === 'supply.fire');
    expect(fires).toHaveLength(1);
    expect(mailKeys).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('SUPPLY-AUTO-PULL-NEXT-VERSIONS', () => {
  const REPO = resolve(import.meta.dir, '../../..');
  const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
  const EXPECT_FILE = join(PACK_ROOT, 'expect/supply.json');

  test('pulls P0->P1 across current, next, and next-next boards while excluding landed, open PR, and human cells', () => {
    const openPrs = extractOpenPrCellIds([
      { number: 44501, title: 'feat: work (OPEN-PR-CELL)', state: 'OPEN' },
      { number: 44502, body: '칸: CLOSED-PR-CELL', state: 'CLOSED' },
    ]);
    const selected = selectGoalsAcrossBoards(
      [
        { version: '0.4.9', items: [cell('DONE-IN-049', 'P0', 'src/done.ts')] },
        {
          version: '0.4.10',
          items: [
            { ...cell('DONE-IN-049', 'P0', 'src/done.ts'), status: 'green' },
            cell('OPEN-PR-CELL', 'P0', 'src/open.ts'),
            { ...cell('HUMAN-CELL', 'P0', 'src/human.ts'), title: 'RFC 설계 결정' },
            { ...cell('CLAUDE-CELL', 'P0', 'src/claude.ts'), owner: 'OP/claude' },
            cell('NEXT-P1', 'P1', 'src/next-p1.ts'),
            cell('NEXT-P0', 'P0', 'src/next-p0.ts'),
          ],
        },
        {
          version: '0.4.11',
          items: [
            cell('NEXT2-P0', 'P0', 'src/next2-p0.ts'),
            cell('NEXT2-P1', 'P1', 'src/next2-p1.ts'),
          ],
        },
      ],
      [],
      id => openPrs.has(id),
      policy.batch_cells,
    );
    expect(selected.map(g => `${g.version}:${g.cell}`)).toEqual([
      '0.4.10:NEXT-P0',
      '0.4.11:NEXT2-P0',
      '0.4.10:NEXT-P1',
      '0.4.11:NEXT2-P1',
    ]);
  });

  test('green/30m below threshold with empty lane triggers firing even when queue >= queue_below', () => {
    const fired: string[][] = [];
    const res = supplyTick(
      { queue: 40, batches: 1, pregate: 2, hands: 1, green30m: 5, emptyLanes: 1 },
      policy,
      {
        goals: () => selectGoals([cell('NEXT-P0', 'P0', 'src/n.ts')], '0.4.10', [], () => false, policy.batch_cells),
        place: (goals) => { fired.push(goals.map(g => g.cell)); return { host: 'idle-host', detail: 'ok' }; },
        exhaust: () => {},
      },
    );
    expect(res.status).toBe('fired');
    expect(fired).toEqual([['NEXT-P0']]);
  });

  test('extractOpenPrCellIds handles priority-prefixed seat titles and refill skips those cells', () => {
    const openPrs = extractOpenPrCellIds([
      { number: 45770, title: '[OP] p1 LAND-LED-FP-PER-PR — fingerprint', state: 'OPEN' },
      { number: 45771, title: '[OP] P0 NEXT-CELL: fix', state: 'OPEN' },
    ]);
    expect(openPrs.has('LAND-LED-FP-PER-PR')).toBe(true);
    expect(openPrs.has('NEXT-CELL')).toBe(true);

    const fired: string[][] = [];
    const res = supplyTick(
      { queue: 10, batches: 0, pregate: 0, hands: 0 },
      policy,
      {
        goals: () => selectGoalsAcrossBoards(
          [{ version: '0.4.13', items: [cell('LAND-LED-FP-PER-PR', 'P1', 'src/a.ts'), cell('ELIGIBLE-CELL', 'P1', 'src/b.ts')] }],
          [],
          id => openPrs.has(id),
          policy.batch_cells,
        ),
        place: (goals) => { fired.push(goals.map(g => g.cell)); return { host: 'idle-host', detail: 'ok' }; },
        exhaust: () => {},
      },
    );
    expect(res.status).toBe('fired');
    expect(fired).toEqual([['ELIGIBLE-CELL']]);
  });

  for (const seed of [1, 2, 3, 4, 5]) { // 출처: SimWorld 5-seed both-engine conformance
    test(`sim scene supply/auto-pull-next-versions seed ${seed} passes on both engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-supply-auto-pull-s${seed}-`));
      try {
        const out = await runSimWorldPackInProcess({
          world: 'supply',
          packRoot: PACK_ROOT,
          only: 'auto-pull-next-versions',
          seed,
          engine: 'both',
          expectFile: EXPECT_FILE,
          expectBaseFile: null,
          runDir,
        });
        for (const row of out.rows) if (row.actual !== 'pass') throw new Error(JSON.stringify(row));
        expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
          'legacy:pass:pass',
          'graph:pass:pass',
        ]);
      } finally {
        rmSync(runDir, { recursive: true, force: true });
      }
    });
  }
});

test('SUPPLY-WATERMARK-BYPASSES-CONDUCTOR hands cells to conductor ledger as written, preserves placed pins, and passes verifyGoal', async () => {
  const REPO = resolve(import.meta.dir, '../../..');
  const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
  const EXPECT_FILE = join(PACK_ROOT, 'expect/supervisors/SUPPLY-WATERMARK-BYPASSES-CONDUCTOR.json');
  const runDir = mkdtempSync(join(tmpdir(), 'sim-supply-conductor-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot: PACK_ROOT,
      only: 'SUPPLY-WATERMARK-BYPASSES-CONDUCTOR',
      seed: 1,
      engine: 'both',
      expectFile: EXPECT_FILE,
      expectBaseFile: null,
      runDir,
    });
    for (const row of out.rows) if (row.actual !== 'pass') throw new Error(JSON.stringify(row));
    expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
      'legacy:pass:pass',
      'graph:pass:pass',
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
