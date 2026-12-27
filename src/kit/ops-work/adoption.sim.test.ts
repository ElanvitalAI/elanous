// GRAPH-ADOPTION-CHOKEPOINT — scenes for c) the conversion-cell door and d) the daily adoption measure (no shadow mode: the real
// policy file, the real gate and tick functions; only the readers are fakes).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OpsWorkEntry } from './index.js';
import { adoptionCellGate, adoptionContractGaps, adoptionTick, latestAdoption, liveRuns, loadGraphAdoptionPolicy, type AdoptionObserved, type DetectInput } from './adoption.js';

const policy = loadGraphAdoptionPolicy();
const NOW = new Date('2026-12-11T00:00:00Z');
const full = {
  contract: 'goal-contract@1', goal: 'X', core: [], edges: [],
  adoption: {
    graph: 'graphs/ops/direct-land.yaml',
    sim: { ref: 'supervisors/DIRECT-LAND-REPLAY', replay: '{stateRoot}/land-graph/train.jsonl', diff_zero: true },
    callers: [{ id: 'train', cell: 'X-TRAIN', file: 'src/land-graph/train/live.ts' }],
    live: { window_h: policy.cells.live.windowH, min_rows: policy.cells.live.minRows, legacy_calls: policy.cells.live.legacyCalls, effect: { metric: 'STOP 이름 비율', before: '0%' } },
    rollback: 'graphs/policies/land-train.yaml land.direct_graph: false',
  },
};
const cell = (over: Record<string, unknown> = {}) => ({ id: 'DIRECT-LAND-ADOPT', title: '직권 착지 스크립트 → 그래프', status: 'yellow', doneCriterion: '호출처 전환', evidence: 'pr:1\neffect-after: STOP 이름 비율 100%', contract: full, ...over });
const obs = (over: Partial<AdoptionObserved> = {}): AdoptionObserved => ({ at: '2026-12-10T20:00:00Z', graphId: 'direct-land', file: 'graphs/ops/direct-land.yaml', owner: 'TRAIN-MANAGER',
  windowH: 24, runs: 12, okRuns: 11, ledgerRuns: 12, ledgerRows: 12, legacyCalls: 0, legacySources: [], registered: true, lastRunAt: '2026-12-10T19:00:00Z', ...over });

const directCell = cell;
const directObs = obs;

describe('c) conversion-cell door (judge before baseline)', () => {
  test('scene: a conversion cell with a «graph exists» contract only is refused — the four stages are named', () => {
    const v = adoptionCellGate(cell({ contract: { contract: 'goal-contract@1', core: [], edges: [] } }), () => obs(), policy, NOW);
    expect(v.need).toBe('missing');
    expect(v.need === 'missing' && v.why).toContain('sim · callers · live · rollback');
  });
  test('the lint names each missing stage (sim not end-to-end · a caller without its sub-cell · no rollback)', () => {
    const c = structuredClone(full);
    c.adoption.sim.diff_zero = false as unknown as true; (c.adoption.callers[0] as { cell?: string }).cell = undefined; c.adoption.rollback = '';
    expect(adoptionContractGaps(c, policy)).toEqual(['sim', 'callers', 'rollback']);
  });
  test('runs that never complete (all incident) → refused · a cell cannot widen the freshness window (review #45164 r2)', () => {
    expect(adoptionCellGate(cell(), () => obs({ okRuns: 0 }), policy, NOW)).toMatchObject({ need: 'missing', why: expect.stringContaining('완료 런 부족') });
    const narrow = structuredClone(full); (narrow.adoption.live as { window_h: number }).window_h = 6;
    expect(adoptionCellGate(cell({ contract: narrow }), () => obs({ at: '2026-12-10T14:00:00Z' }), policy, NOW).need).toBe('missing'); // 10h old > the cell's 6h
        const wide = structuredClone(full); (wide.adoption.live as { window_h: number }).window_h = policy.cells.live.windowH * 400;
    expect(adoptionCellGate(cell({ contract: wide }), () => obs({ at: '2026-12-01T00:00:00Z' }), policy, NOW).need).toBe('missing');
  });
  test('scene: stages declared but 0 real runs in the window → refused (connection is not completion)', () => {
    const v = adoptionCellGate(cell(), () => obs({ runs: 0 }), policy, NOW);
    expect(v.need === 'missing' && v.why).toContain('실제 런 부족');
  });
  test('malformed or future adoption observations cannot establish live adoption', () => {
    for (const bad of [
      { runs: undefined }, { okRuns: undefined }, { legacyCalls: undefined },
      { legacyCalls: -1 }, { runs: 1.5 }, { graphId: 'other' },
      { at: '2026-12-11T00:00:01Z' },
    ]) {
      expect(adoptionCellGate(cell(), () => obs(bad as Partial<AdoptionObserved>), policy, NOW).need).toBe('missing');
    }
    expect(adoptionCellGate(cell(), () => obs({ at: '2026-12-10T00:00:00Z', lastRunAt: '2026-12-10T00:00:00Z' }), policy, NOW).need).toBe('met');
  });
  test('a 24 hour contract cannot be satisfied by a shorter observation window or inconsistent counts', () => {
    expect(adoptionCellGate(cell(), () => obs({ windowH: 1 }), policy, NOW).need).toBe('missing');
    expect(adoptionCellGate(cell(), () => obs({ runs: 1, okRuns: 2 }), policy, NOW).need).toBe('missing');
  });
  test('the graph run itself must fall in the current 24 hour window', () => {
    for (const lastRunAt of [null, '2026-12-09T23:59:59Z', '2026-12-10T21:00:00Z', '2026-12-11T00:00:01Z', 'not a date']) {
      expect(adoptionCellGate(cell(), () => obs({ lastRunAt }), policy, NOW).need).toBe('missing');
    }
    expect(adoptionCellGate(cell(), () => obs({ at: NOW.toISOString(), lastRunAt: '2026-12-10T00:00:00Z' }), policy, NOW).need).toBe('met');
  });
  test('old path still live → refused · stale observation → refused · no observation → refused', () => {
    expect(adoptionCellGate(cell(), () => obs({ legacyCalls: 3, legacySources: ['process:op-direct-land-v2.sh'] }), policy, NOW).need).toBe('missing');
    expect(adoptionCellGate(cell(), () => obs({ at: '2026-12-08T00:00:00Z' }), policy, NOW).need).toBe('missing');
    expect(adoptionCellGate(cell(), () => null, policy, NOW).need).toBe('missing');
  });
  test('a directly invoked graph with valid evidence does not require trigger registration', () => {
    expect(adoptionCellGate(cell(), () => obs({ registered: false }), policy, NOW).need).toBe('met');
  });
  test('an unregistered graph cannot complete adoption', () => {
    const cell = () => directCell({ contract: { ...full, adoption: { ...full.adoption, graph: 'graphs/ops/res-patrol.yaml' } } });
    const obs = (over: Partial<AdoptionObserved>) => directObs({ ...over, graphId: 'res-patrol', file: 'graphs/ops/res-patrol.yaml' });
    expect(adoptionCellGate(cell(), () => obs({ registered: false }), policy, NOW).need).toBe('missing');
    expect(adoptionCellGate(cell(), () => obs({ registered: true }), policy, NOW).need).toBe('met');
    expect(adoptionCellGate(cell(), () => obs({ registered: undefined }), policy, NOW).need).toBe('missing');
  });
  test('no effect-after line → refused · all present → met with the numbers', () => {
    expect(adoptionCellGate(cell({ evidence: 'pr:1' }), () => obs(), policy, NOW).need).toBe('missing');
    const v = adoptionCellGate(cell(), () => obs(), policy, NOW);
    expect(v).toEqual({ need: 'met', note: 'adoption direct-land: 런 12/24h · 옛 경로 0 · 효과 STOP 이름 비율 0% → STOP 이름 비율 100%' });
  });
  test('scene (OPS-SCRIPTS-TO-GRAPH 12-03): a done-when asking for handoff cells is not signed on the baseline without a handoff line', () => {
    const c = { id: 'OPS-SCRIPTS-TO-GRAPH', status: 'yellow', title: '운영 스크립트 정리', doneCriterion: '본보기 그래프 1개의 실행 영수 및 나머지 족별 칸 인계가 기록됨', evidence: 'pr:42045' };
    expect(adoptionCellGate(c, () => null, policy, NOW).need).toBe('missing');
    expect(adoptionCellGate({ ...c, evidence: 'pr:42045\nhandoff: RAIL-HOSTS-MAP FED-OBSERVE-ADOPT' }, () => null, policy, NOW).need).not.toBe('missing');
  });
  test('an ordinary cell is untouched — script and graph on one line, «FU 칸» edges (review #45164 r1)', () => {
    for (const c of [
      { id: 'UI-FIX', title: '버튼 색', doneCriterion: '시험 통과' },
      { id: 'R-1', title: '`scripts/ratchets` 에서 graph 노드 시험 통과', doneCriterion: '시험 통과' },
      { id: 'R-2', title: 'TypeScript 를 고쳐 land graph 틱 단축', doneCriterion: '필수 통과 · 엣지는 FU 칸으로 분리' },
      { id: 'R-3', title: '호스트 이름 하드코딩 래칫 — 그래프·스크립트·크론에 호스트 이름 새로 추가 금지', doneCriterion: '후속 칸 없음' },
    ]) expect({ id: c.id, v: adoptionCellGate({ ...c, evidence: 'pr:9' }, () => null, policy, NOW) }).toEqual({ id: c.id, v: { need: 'n/a' } });
  });
  test('a conversion is recognised by the contract block, the «전환:» prefix or «운영 스크립트 → 그래프»', () => {
    for (const title of ['전환: rail-now 호출처', '처방: 운영 스크립트 → 그래프/제품 전환(보일 때마다)', 'ops scripts to graphs']) {
      expect({ title, need: adoptionCellGate({ id: 'X', title, evidence: 'pr:9' }, () => null, policy, NOW).need }).toEqual({ title, need: 'missing' });
    }
  });
});

const entry = (graphId: string, replaces: string[], owner = 'TRAIN-MANAGER'): OpsWorkEntry =>
  ({ graphId, file: `graphs/ops/${graphId}.yaml`, uses: [], header: { owner, purpose: 'p', replaces } as unknown as OpsWorkEntry['header'] });

describe('d) daily adoption measure (guardian node)', () => {
  const noAllow = { ...policy, references: { ...policy.references, allow: [] } }; // the allow-expiry scene sets its own rows
  const base = (over: Partial<DetectInput> = {}): DetectInput => ({
    entries: [entry('direct-land', ['{seatState}/OP/tools/op-direct-land-v2.sh']), entry('rail', ['{seatState}/OP/tools/rail-now.sh'], 'RELEASE-ROCKET')],
    declaredAt: () => new Date('2026-12-01T00:00:00Z'),
    runs: g => (g === 'rail' ? { runs: 6, okRuns: 5, lastRunAt: '2026-12-10T22:00:00Z' } : { runs: 0, okRuns: 0, lastRunAt: null }),
    legacy: e => (e.graphId === 'direct-land' ? { count: 40, sources: ['process:op-direct-land-v2.sh'] } : { count: 0, sources: [] }),
    registered: e => e.graphId === 'rail', policy: noAllow, now: NOW, ...over,
  });
  const ports = (dir: string, open: string[] = []) => {
    const raised: { key: string; owner: string; detail: string }[] = []; const resolved: string[] = [];
    return { raised, resolved, p: { stampPath: join(dir, 'adoption.stamp'), ledgerPath: join(dir, 'adoption.jsonl'), openKeys: () => open,
      raise: (f: { key: string; owner: string; detail: string }) => { raised.push(f); return 'opened'; }, resolve: (k: string) => { resolved.push(k); } } };
  };

  test('upgrade accepts a valid legacy latest observation without ledgerRows despite an existing daily stamp', () => {
    const root = mkdtempSync(join(tmpdir(), 'gac-'));
    const dir = join(root, 'ops-graphs'); mkdirSync(dir);
    const { p } = ports(dir);
    const { ledgerRows: _ledgerRows, ...legacy } = obs();
    writeFileSync(join(dir, 'direct-land.jsonl'), Array.from({ length: 12 }, (_, i) => JSON.stringify({ at: '2026-12-10T19:00:00Z', runId: `r${i}`, outcome: 'ok' })).join('\n') + '\n');
    writeFileSync(p.ledgerPath, JSON.stringify(legacy) + '\n');
    writeFileSync(p.stampPath, NOW.toISOString());
    expect(adoptionTick(base(), p).skipped).toBe(true);
    expect(latestAdoption(p.ledgerPath, 'direct-land')).toMatchObject({ ledgerRuns: 12, ledgerRows: 12 });
    expect(latestAdoption(p.ledgerPath, 'direct-land')).toMatchObject({ ledgerRuns: 12, ledgerRows: 12 });
    expect(adoptionCellGate(cell(), id => latestAdoption(p.ledgerPath, id), policy, NOW).need).toBe('met');
    expect(readFileSync(p.stampPath, 'utf8')).toBe(NOW.toISOString());
    expect(readFileSync(p.ledgerPath, 'utf8')).toBe(JSON.stringify(legacy) + '\n');
    const { ledgerRuns: _ledgerRuns, ...olderLegacy } = legacy;
    writeFileSync(p.ledgerPath, JSON.stringify(olderLegacy) + '\n');
    expect(adoptionCellGate(cell(), id => latestAdoption(p.ledgerPath, id), policy, NOW).need).toBe('met');
    writeFileSync(p.ledgerPath, JSON.stringify({ ...olderLegacy, ledgerRows: 12 }) + '\n');
    expect(adoptionCellGate(cell(), id => latestAdoption(p.ledgerPath, id), policy, NOW).need).toBe('missing');
  });

  test('legacy reassessment refuses missing, broken, or only later step-ledger records', () => {
    const root = mkdtempSync(join(tmpdir(), 'gac-upgrade-'));
    const dir = join(root, 'ops-graphs'); mkdirSync(dir);
    const { p } = ports(dir);
    const { ledgerRows: _rows, ledgerRuns: _runs, ...legacy } = obs();
    writeFileSync(p.ledgerPath, JSON.stringify(legacy) + '\n');
    writeFileSync(p.stampPath, NOW.toISOString());
    const assess = () => adoptionCellGate(cell(), id => latestAdoption(p.ledgerPath, id), policy, NOW);
    expect(assess().need).toBe('missing');
    writeFileSync(join(dir, 'direct-land.jsonl'), '{broken\n');
    expect(latestAdoption(p.ledgerPath, 'direct-land')?.ledgerRows).toBeNull();
    expect(assess().need).toBe('missing');
    writeFileSync(join(dir, 'direct-land.jsonl'), JSON.stringify({ at: '2026-12-10T21:00:00Z', runId: 'later', outcome: 'ok' }) + '\n');
    expect(latestAdoption(p.ledgerPath, 'direct-land')?.ledgerRows).toBe(0);
    expect(assess().need).toBe('missing');
  });

  test('scene: a graph with 0 live runs whose old script still runs → two owner incidents (idle · legacy-live) and observation rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gac-'));
    const { raised, p } = ports(dir);
    const t = adoptionTick(base(), p);
    expect(t.skipped).toBe(false);
    expect(raised.map(r => `${r.key} → ${r.owner}`)).toEqual(['graph-adoption:idle:direct-land → TRAIN-MANAGER', 'graph-adoption:legacy-live:direct-land → TRAIN-MANAGER']);
    expect(raised[0]!.detail).toContain('실제 런 0');
    const row = latestAdoption(p.ledgerPath, 'direct-land')!;
    expect([row.runs, row.legacyCalls, row.registered]).toEqual([0, 40, false]);
    expect(latestAdoption(p.ledgerPath, 'rail')!.runs).toBe(6);
  });
  test('once a day: a second tick inside every_hours is skipped · a fixed graph resolves its open incident', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gac-'));
    const first = ports(dir); adoptionTick(base(), first.p);
    expect(adoptionTick(base(), first.p).skipped).toBe(true);
    const later = new Date(NOW.getTime() + 25 * 3_600_000);
    const fixed = ports(dir, ['graph-adoption:idle:direct-land', 'graph-adoption:legacy-live:direct-land', 'other:x']);
    const t = adoptionTick(base({ now: later, runs: () => ({ runs: 9, okRuns: 9, lastRunAt: later.toISOString(), ledgerRows: 9 }), legacy: () => ({ count: 0, sources: [] }) }), fixed.p);
    expect(fixed.raised).toEqual([]);
    expect(t.resolved).toEqual(['graph-adoption:idle:direct-land', 'graph-adoption:legacy-live:direct-land']);
  });
  test('unknown sources cannot resolve an incident and known calls still raise it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gac-'));
    const { p, raised, resolved } = ports(dir, ['graph-adoption:legacy-live:rail']);
    adoptionTick(base({ legacy: () => ({ count: null, knownCount: 2, sources: ['unread'] }) }), p);
    expect(raised.some(r => r.key === 'graph-adoption:legacy-live:direct-land')).toBe(true);
    expect(resolved).toEqual([]);
    expect(latestAdoption(p.ledgerPath, 'direct-land')?.legacyCalls).toBeNull();
  });
  test('scene: a graph that runs but never completes ok (rail 12-01~12-10: 38 runs, all incident) → «failing» to its owner', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gac-'));
    const { raised, p } = ports(dir);
    adoptionTick(base({ entries: [entry('rail', [], 'RELEASE-ROCKET')], runs: () => ({ runs: 16, okRuns: 0, lastRunAt: '2026-12-10T04:03:05Z', ledgerRuns: 16 }), legacy: () => ({ count: 0, sources: [] }) }), p);
    expect(raised.map(r => `${r.key} → ${r.owner}`)).toEqual(['graph-adoption:failing:rail → RELEASE-ROCKET']);
  });
  test('an allow row close to expiry → fallback to the replacing graph owner when the cell is unknown', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gac-'));
    const { raised, p } = ports(dir);
    const soon = { ...policy, references: { ...policy.references, allow: [{ file: 'src/a.ts', script: 'op-direct-land-v2.sh', reason: 'r', cell: 'C-1', expires: '2026-12-12' }, { file: 'src/b.ts', script: 'rail-now.sh', reason: 'r', cell: 'C-2', expires: '2027-01-30' }] } };
    adoptionTick(base({ policy: soon, legacy: () => ({ count: 0, sources: [] }), runs: () => ({ runs: 3, okRuns: 3, lastRunAt: NOW.toISOString() }) }), p);
    expect(raised.map(r => `${r.key} → ${r.owner}`)).toEqual(['graph-adoption:allow-expiring:C-1:src/a.ts:op-direct-land-v2.sh → TRAIN-MANAGER']);
  });
  test('a full tick does not defer the allow-expiry incident (it goes first)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gac-'));
    const { raised, p } = ports(dir);
    const many = Array.from({ length: policy.detect.incident.maxPerTick }, (_, i) => entry(`g${i}`, [`{seatState}/OP/tools/x${i}.sh`]));
    const soon = { ...policy, references: { ...policy.references, allow: [{ file: 'src/a.ts', script: 'x0.sh', reason: 'r', cell: 'C-1', expires: '2026-12-12' }] } };
    adoptionTick(base({ entries: many, policy: soon }), p);
    expect(raised[0]!.key).toBe('graph-adoption:allow-expiring:C-1:src/a.ts:x0.sh');
  });
  test('a freshly declared graph is not «idle» yet (idle_after_days)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gac-'));
    const { raised, p } = ports(dir);
    adoptionTick(base({ declaredAt: () => new Date(NOW.getTime() - 3_600_000), legacy: () => ({ count: 0, sources: [] }) }), p);
    expect(raised).toEqual([]);
  });
  test('liveRuns counts distinct run ids in the step ledger and run dirs inside the window', () => {
    const root = mkdtempSync(join(tmpdir(), 'gac-'));
    mkdirSync(join(root, 'ops-graphs')); mkdirSync(join(root, 'graph-runs', 'g', 'r-old'), { recursive: true }); mkdirSync(join(root, 'graph-runs', 'g', 'r-new'));
    writeFileSync(join(root, 'ops-graphs', 'g.jsonl'), [
      { at: '2026-12-10T10:00:00Z', runId: 'a', nodeId: 'x', outcome: 'ok' }, { at: '2026-12-10T10:01:00Z', runId: 'a', nodeId: 'y', outcome: 'ok' },
      { at: '2026-12-10T11:00:00Z', runId: 'b', nodeId: 'x', outcome: 'fail' }, { at: '2026-12-10T11:00:01Z', runId: 'b', builtin: 'incident', outcome: 'ok' },
      { at: '2026-12-10T12:00:00Z', runId: 'c', nodeId: 'trigger-register', outcome: 'fail' }, { at: '2026-12-10T12:00:01Z', runId: 'c', nodeId: 'z', outcome: 'ok' },
      { at: '2026-12-10T13:00:00Z', runId: 'd', nodeId: 'lock', builtin: 'lock-acquire', outcome: 'fail' },
      { at: '2026-12-01T10:00:00Z', runId: 'old', nodeId: 'x', outcome: 'ok' }].map(r => JSON.stringify(r)).join('\n') + '\n');
    const old = new Date('2026-12-01T00:00:00Z'); utimesSync(join(root, 'graph-runs', 'g', 'r-old'), old, old);
    const r = liveRuns(root, 'g', new Date('2026-12-10T00:00:00Z'));
    // a run without a `done` builtin that never failed is ok (direct-land declares none) · a run with a failed row / incident is not
    expect(r.runs).toBe(5); expect(r.okRuns).toBe(2); expect(r.ledgerRuns).toBe(4); expect(r.ledgerRows).toBe(7); // c: a tolerated step fail still completed · d: stopped on a fail (no incident node) did not
    writeFileSync(join(root, 'ops-graphs', 'g.jsonl'), '{broken\n');
    expect(liveRuns(root, 'g', new Date('2026-12-10T00:00:00Z')).ledgerRows).toBeNull();
    expect(readFileSync(join(root, 'ops-graphs', 'g.jsonl'), 'utf8').length).toBeGreaterThan(0);
  });
});
