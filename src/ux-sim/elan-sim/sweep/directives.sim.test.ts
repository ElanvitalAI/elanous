// DIRECTIVE-CONFORMANCE-LEDGER — the patrol's directive layer (graphs/policies/directive-conformance.yaml · 대표 12-13 08:4x
// «2주 동안 지시한 내용인데 시스템 구조로 정착이 안 된 게 이상하다»).
// Scene: a 대표 directive whose metric is breached in two hourly sweeps (synthetic state root: «같은 identity 재게이트» 3 > 0) →
// exactly one P0 cell for the directive's own owner · a third sweep folds (no second cell) · a metric that cannot be read is
// «partial», never a pass · the ledger on this tree parses and every path it names exists.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CellBoard } from './findings.js';
import { DIRECTIVE_SHAPE, evaluateCheck, loadDirectiveLedger, parseDirectiveLedger, sweepDirectives } from './directives.js';
import { loadSweepPolicy } from './policy.js';
import { recordSweep } from './sweep.js';
import { runSweepCli } from './cli.js';
import { parse as parseYaml } from 'yaml';
import { readFileSync } from 'node:fs';

const P = loadSweepPolicy();
const REPO = join(import.meta.dir, '../../../..');
const NOW = new Date('2026-12-13T02:00:00.000Z');
const hour = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
const TM_BOUND = { policy: 'graphs/loop-agents/train-manager/agent.yaml', path: ['policies', 'land_regate_same_identity_max'] };

const ledger = (rows: string) => `schema: 1\ndirectives:\n${rows}`;
const row = (id: string, owner: string, check: string) =>
  `  - { id: "${id}", said_kst: "2026-11-28 17:48", rule: "같은 head 재게이트 금지 ${id}", domain: land, owner: ${owner},\n` +
  `      enforce: [{ kind: policy, path: graphs/land/train-situations.yaml }], scene: src/ux-sim/sim-world/land/smart-merge-graph.ts,\n` +
  `      metric: { source: train-supervision, key: kpi.land_regate_same_identity${check ? `, check: ${check}` : ''} }, status: settled, hole: [] }\n`;
const regateCheck = (file = 'loop-agents/train-manager/train-supervision.json') =>
  `{ file: ${file}, path: [kpi, land_regate_same_identity], at_most: { policy: ${TM_BOUND.policy}, path: [policies, land_regate_same_identity_max] } }`;

function stateWith(value: unknown): string {
  const root = mkdtempSync(join(tmpdir(), 'directive-sweep-'));
  mkdirSync(join(root, 'loop-agents/train-manager'), { recursive: true });
  writeFileSync(join(root, 'loop-agents/train-manager/train-supervision.json'), JSON.stringify({ kpi: { land_regate_same_identity: value } }));
  return root;
}
function fakeBoard(): CellBoard & { added: { id: string; owner?: string; priority?: string; title: string }[] } {
  const ids = new Set<string>();
  const added: { id: string; owner?: string; priority?: string; title: string }[] = [];
  return { added, has: id => ids.has(id), add: c => { ids.add(c.id); added.push({ id: c.id, owner: c.owner, priority: c.priority, title: c.title }); } };
}

describe('directive layer — a directive metric breach becomes the owner\'s P0 cell', () => {
  test('scene: breach in two sweeps → one P0 cell for the directive owner (not the liaison up) · a third sweep folds', () => {
    const rows = parseDirectiveLedger(ledger(row('5045', 'TRAIN-MANAGER', regateCheck())));
    const stateRoot = stateWith(3);
    const board = fakeBoard();
    const ports = { board, mail: null };
    const sweep = (at: Date) => recordSweep([sweepDirectives(P, { stateRoot, repoRoot: REPO, rows })], P, { stateRoot, map: null, now: at, ports });

    const l1 = sweepDirectives(P, { stateRoot, repoRoot: REPO, rows });
    expect([l1.status, l1.findings.length, l1.seen.breached]).toEqual(['ok', 1, 1]);
    expect(l1.findings[0]).toMatchObject({ elan: 'TRAIN-MANAGER', shape: DIRECTIVE_SHAPE, subject: '5045', source: 'directive', severity: 'high' });
    expect(l1.findings[0]!.evidence).toContain('= 3 > 상한 0');

    expect(sweep(hour(0)).cells).toEqual([]);                    // one flap is not a cell
    const r2 = sweep(hour(1));
    expect(r2.cells).toHaveLength(1);
    expect(board.added).toHaveLength(1);
    expect(board.added[0]).toMatchObject({ owner: 'TRAIN-MANAGER', priority: 'P0' });
    expect(board.added[0]!.id.startsWith(P.directives.prefix)).toBe(true);
    expect(board.added[0]!.title).toContain('5045');
    expect(sweep(hour(2)).cells).toEqual([]);                    // folded into its row — no second cell
    expect(board.added).toHaveLength(1);
  });

  test('edge — two directives of one owner are two cells (keyed per directive, not folded into one)', () => {
    const rows = parseDirectiveLedger(ledger(row('5045', 'TRAIN-MANAGER', regateCheck()) + row('ts:2026-11-30T21:07:00Z', 'TRAIN-MANAGER', regateCheck())));
    const stateRoot = stateWith(2);
    const board = fakeBoard();
    for (const h of [0, 1]) recordSweep([sweepDirectives(P, { stateRoot, repoRoot: REPO, rows })], P, { stateRoot, map: null, now: hour(h), ports: { board, mail: null } });
    expect(new Set(board.added.map(c => c.id)).size).toBe(2);
  });

  test('edge — «2회 연속» is consecutive: breach → ok → breach and breach → unmeasured → breach open no cell · two in a row do', () => {
    const rows = parseDirectiveLedger(ledger(row('5045', 'TRAIN-MANAGER', regateCheck())));
    const stateRoot = stateWith(3);
    const file = join(stateRoot, 'loop-agents/train-manager/train-supervision.json');
    const put = (v: unknown) => writeFileSync(file, JSON.stringify({ kpi: { land_regate_same_identity: v } }));
    const board = fakeBoard();
    const sweep = (h: number) => recordSweep([sweepDirectives(P, { stateRoot, repoRoot: REPO, rows })], P, { stateRoot, map: null, now: hour(h), ports: { board, mail: null } });
    put(3); sweep(0);
    put(0); sweep(1);                                            // within the bound — the streak breaks
    put(3); expect(sweep(2).cells).toEqual([]);
    put('?'); sweep(3);                                          // unmeasured — not a continuation either
    put(3); expect(sweep(4).cells).toEqual([]);
    expect(board.added).toHaveLength(0);
    expect(sweep(5).cells).toHaveLength(1);                      // 4 → 5: two sweeps in a row
  });

  test('edge — breach → broken ledger (layer skipped) → breach opens no cell (a skipped sweep breaks the streak)', () => {
    const rows = parseDirectiveLedger(ledger(row('5045', 'TRAIN-MANAGER', regateCheck())));
    const stateRoot = stateWith(3);
    const board = fakeBoard();
    const run = (h: number, layer = sweepDirectives(P, { stateRoot, repoRoot: REPO, rows })) => recordSweep([layer], P, { stateRoot, map: null, now: hour(h), ports: { board, mail: null } });
    run(0);
    const broken = mkdtempSync(join(tmpdir(), 'directive-broken-'));
    mkdirSync(join(broken, 'graphs/policies'), { recursive: true });
    writeFileSync(join(broken, 'graphs/policies/directive-conformance.yaml'), 'schema: 2\n');
    expect(run(1, sweepDirectives(P, { stateRoot, repoRoot: broken })).cells).toEqual([]);
    expect(run(2).cells).toEqual([]);
    expect(board.added).toHaveLength(0);
  });

  test('edge — --expect-clear on a directive breach needs the directive id (a two-part key is no proof) · a breached key → rc 1', async () => {
    const stateRoot = stateWith(3);
    writeFileSync(join(stateRoot, 'loop-agents/train-manager/train-supervision.json'), JSON.stringify({ kpi: { land_regate_same_identity: 3, land_refusal_top1_cleared_1h: 1 } }));
    mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(join(stateRoot, 'land-graph/pr-triage.json'), JSON.stringify({ kpi: { inactive_prs: 0 } }));
    // REVIEW-TRIAGE-AT-HAND-DOOR: the review-triage status rows (16800 · 16859 · 3461) within their bounds — only 5045 breaches.
    mkdirSync(join(stateRoot, 'review-triage'), { recursive: true });
    writeFileSync(join(stateRoot, 'review-triage/status.json'), JSON.stringify({ fail_rounds_p90: 1, pre_land_security_waits: 0, edge_blocked_lands: 0 }));
    mkdirSync(join(stateRoot, 'fleet-spot-kpi'), { recursive: true });
    writeFileSync(join(stateRoot, 'fleet-spot-kpi/status.json'), JSON.stringify({ idleOverLimitCount: 0, unjustifiedOnDemandHours: 0 }));
    const was = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = stateRoot;
    try {
      expect(await runSweepCli({ only: 'directive', dryRun: true, expectClear: 'TRAIN-MANAGER|directive-breach', json: true })).toBe(2);
      expect(await runSweepCli({ only: 'directive', dryRun: true, expectClear: 'TRAIN-MANAGER|directive-breach|5045', json: true })).toBe(1);
      expect(await runSweepCli({ only: 'directive', dryRun: true, expectClear: 'OP|directive-breach|5096', json: true })).toBe(0);
    } finally { if (was === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = was; }
  });

  test('within the bound → no finding · the layer is ok', () => {
    const rows = parseDirectiveLedger(ledger(row('5045', 'TRAIN-MANAGER', regateCheck())));
    const l = sweepDirectives(P, { stateRoot: stateWith(0), repoRoot: REPO, rows });
    expect([l.status, l.findings.length, l.seen.checked]).toEqual(['ok', 0, 1]);
  });

  test('edge — a metric file that is missing, a value that is not a number, a bound that cannot be read → partial, never a pass', () => {
    const missing = parseDirectiveLedger(ledger(row('A', 'TRAIN-MANAGER', regateCheck('loop-agents/nobody/none.json'))));
    const l1 = sweepDirectives(P, { stateRoot: stateWith(3), repoRoot: REPO, rows: missing });
    expect([l1.status, l1.findings.length]).toEqual(['partial', 0]);
    expect(l1.why).toContain('미측정');
    const l2 = sweepDirectives(P, { stateRoot: stateWith('?'), repoRoot: REPO, rows: parseDirectiveLedger(ledger(row('B', 'TRAIN-MANAGER', regateCheck()))) });
    expect([l2.status, l2.findings.length]).toEqual(['partial', 0]);
    const v = evaluateCheck({ file: 'loop-agents/train-manager/train-supervision.json', path: ['kpi', 'land_regate_same_identity'], atMost: { policy: 'graphs/policies/none.yaml', path: ['x'] } }, { stateRoot: stateWith(3), repoRoot: REPO });
    expect(v.kind).toBe('unread');
  });

  test('edge — a broken ledger skips the layer loudly (never «no directive»)', () => {
    const repoRoot = mkdtempSync(join(tmpdir(), 'directive-ledger-'));
    mkdirSync(join(repoRoot, 'graphs/policies'), { recursive: true });
    writeFileSync(join(repoRoot, 'graphs/policies/directive-conformance.yaml'), 'schema: 2\n');
    const l = sweepDirectives(P, { stateRoot: stateWith(3), repoRoot });
    expect([l.status, l.findings.length]).toEqual(['skipped', 0]);
  });

  test('the parser holds the ledger honest — a missing part must be listed as a hole · settled ⇔ no hole · ids unique', () => {
    const settledNoScene = ledger(row('X', 'OP', '').replace('scene: src/ux-sim/sim-world/land/smart-merge-graph.ts', 'scene: null'));
    expect(() => parseDirectiveLedger(settledNoScene)).toThrow(/misses \[scene\]/u);
    const holeButComplete = ledger(row('Y', 'OP', '').replace('status: settled, hole: []', 'status: settled, hole: [metric]'));
    expect(() => parseDirectiveLedger(holeButComplete)).toThrow(/contradicts/u);
    expect(() => parseDirectiveLedger(ledger(row('Z', 'OP', '') + row('Z', 'OP', '')))).toThrow(/repeats Z/u);
  });
});

describe('the ledger on this tree', () => {
  test('parses · every owner is a liaison-map actor · every enforce and scene path exists · the checks point at real policy keys', () => {
    const rows = loadDirectiveLedger(REPO);
    expect(rows.length).toBeGreaterThan(30);
    const actors = (parseYaml(readFileSync(join(REPO, 'graphs/policies/liaison-map.yaml'), 'utf8')) as { actors: Record<string, unknown> }).actors;
    const raw = (parseYaml(readFileSync(join(REPO, 'graphs/policies/directive-conformance.yaml'), 'utf8')) as { directives: { id: string; enforce: { path: string }[]; scene: string | null }[] }).directives;
    for (const r of rows) expect(actors[r.owner], `${r.id} owner ${r.owner}`).toBeDefined();
    for (const r of raw) {
      for (const e of r.enforce) expect(existsSync(join(REPO, e.path)), `${r.id} enforce ${e.path}`).toBe(true);
      if (r.scene) expect(existsSync(join(REPO, r.scene)), `${r.id} scene ${r.scene}`).toBe(true);
    }
    for (const r of rows.filter(x => x.check)) {
      for (const b of [r.check!.atMost, r.check!.atLeast]) {
        if (!b || typeof b === 'number') continue;
        const v = b.path.reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], parseYaml(readFileSync(join(REPO, b.policy), 'utf8')));
        expect(typeof v, `${r.id} bound ${b.policy} ${b.path.join('.')}`).toBe('number');
      }
    }
  });
});
