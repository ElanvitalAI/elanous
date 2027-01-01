// 착지 집사 — sims replaying the 11-27 queue (seeds A·B·C·D). Fake ports only: no gh, no ssh, no mail store.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { appendLedger, landFiredPath, type Focused, type LandDeps, type PrInfo, type Receipt } from '../land-graph/land-graph.js';
import { answer as answerWith } from '../land-graph/voice.js';
import { landGraphAgentTick, landVoiceView } from '../loop-agent/v3/land-graph-kind.js';
import { writeLandStewardTickFile } from '../loop-agent/v3/kind-runners.js';
import { extractValue, parseCanaryPack } from '../kit/canary/index.js';
import { fileMemory, loadCards, STEWARD_ID, STEWARD_SEAT, STEWARD_SUPERVISOR, stewardHome, type StewardCards } from './memory.js';
import { fileAgentMemory } from '../loop-agent/memory.js';
import { BESPOKE_AGENTS, hasBody } from '../loop-agent/registry.js';
import { lanes, loadLandPolicy, trainOrderOf } from '../land-graph/lane-order.js';

// CODE-BODY-TO-KIND: the steward = the land-graph.tick ⊕ kpi-voice kinds with the land-steward package
const stewardTick = (d: LandDeps, p: Parameters<typeof landGraphAgentTick>[1], c: StewardCards) => landGraphAgentTick(d, p, c, { id: STEWARD_ID, address: STEWARD_SEAT, l0Fallback: STEWARD_SUPERVISOR });
const voiceView = (d: LandDeps) => landVoiceView(d, STEWARD_SEAT);
const answer = (q: string, v: Parameters<typeof answerWith>[1]) => answerWith(q, v, { id: STEWARD_ID, l0: STEWARD_SUPERVISOR });
const trainOrder = trainOrderOf(loadLandPolicy()!.laneOrder.train!);

const ORG = join(mkdtempSync(join(tmpdir(), 'ls-org-')), 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
const hx = (n: number, c = 'a') => `${String(n).padStart(6, '0')}${c.repeat(34)}`;
const mk = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({ number: n, head: hx(n), base: 'main', draft: false, state: 'OPEN', title: `pr ${n}`, author: 'UX', files: [`src/f${n}.ts`], headRef: `b${n}`, createdAt: '2026-11-27T05:00:00Z', ...o });
const rc = (pr: number, head: string, o: Partial<Receipt> = {}): Receipt => ({ dir: `/r/${pr}-${head.slice(0, 12)}-minim5`, head, host: 'minim5', focused: [`src/f${pr}.test.ts`], rawDir: '', focusedExit: 0, ...o });
const NOW = new Date('2026-11-27T00:00:00Z'); // 09:00 KST
const cards = loadCards();

interface World { prs: PrInfo[]; receipts: Map<number, Receipt>; focused: Map<number, Focused>; nd: Set<number>; tsc: Set<number>; terra?: Map<number, string> }
function deps(s: string, w: World, posts: string[], o: Partial<LandDeps> = {}): LandDeps {
  const merged = new Set<number>();
  return {
    now: () => NOW, stateRoot: s, mode: 'live', slots: 2, org: { path: ORG },
    listPrs: async () => w.prs.filter(p => !merged.has(p.number)).map(p => ({ ...p })),
    prNow: async n => { const p = w.prs.find(x => x.number === n); return p ? { ...p, state: merged.has(n) ? 'MERGED' : p.state } : null; },
    receipt: (n, h) => (w.receipts.get(n)?.head === h ? w.receipts.get(n)! : null), olderReceiptHead: () => null,
    focused: r => w.focused.get(Number(r.dir.split('/')[2]!.split('-')[0])) ?? { pass: 5, fail: 0 }, security: () => [],
    baselineDiff: n => (w.nd.has(n) ? { receipt: `/e/nd${n}/namediff.json`, command: 'bun test x', headPass: 40, headFail: 2 } : null),
    terra: n => (w.terra?.has(n) ? { verdict: w.terra.get(n)!, securityFindings: [] } : null),
    land: async p => { if (w.tsc.has(p.number)) return { rc: 10, text: 'STOP tsc-preflight rc=1 (land-enqueue …)' }; merged.add(p.number); return { rc: 0, text: 'merged' }; },
    post: (to, b) => { posts.push(`${to} ${b}`); }, record: () => {},
    finisher: { launchPregate: () => ({ ok: true, pid: 9 }), alive: () => true, refresh: () => ({ result: 'error' }) },
    ...o,
  };
}
const lines: string[] = [];
// KPI-COUNT-DEFINITIONS (#43969): lands/h is counted from main's first-parent «(#N)» log — the scene's main has no lands in its hour
// (an empty log), never the real checkout's history.
const emptyMainLog = () => ({ status: 0, stdout: '', stderr: '' });
const ports = (s: string) => ({ memory: fileMemory(s), channel: (l: string) => { lines.push(l); }, runLandGit: emptyMainLog });

test('land body writes its address without rewriting earlier unattributed ticks', async () => {
  const s = mkdtempSync(join(tmpdir(), 'ls-writer-'));
  const mem = fileMemory(s);
  mem.appendCase({ at: NOW.toISOString(), kind: 'tick', subject: 'old', why: 'unknown writer' });
  const before = readFileSync(join(mem.root, 'cases.jsonl'), 'utf8');
  const w: World = { prs: [], receipts: new Map(), focused: new Map(), nd: new Set(), tsc: new Set() };
  const result = await stewardTick(deps(s, w, []), ports(s), cards);
  expect(result.outcome).toBe('completed');
  const text = readFileSync(join(mem.root, 'cases.jsonl'), 'utf8');
  expect(text.startsWith(before)).toBe(true);
  const rows = text.trim().split('\n').map(line => JSON.parse(line));
  expect(rows[0].extra?.writer).toBeUndefined();
  expect(rows[1].extra?.writer).toBe('TRAIN-MANAGER');
  expect(mem.readState().ticks).toBe(1);
});

describe('seed A — 11-27 08:4x queue (the stopgap runner list)', () => {
  const w: World = {
    prs: [mk(39891, { title: '\u{1F451} sidetab consumer', files: ['src/msg/a.ts'] }), mk(40355, { files: ['src/session-autopilot/x.ts'] }), mk(39794, { files: ['src/ux-sim/k.ts'] }),
      mk(40157, { files: ['src/ux-sim/s.ts'] }), mk(39960, { author: 'RES', files: ['src/resources/l.ts'] }), mk(40085)],
    receipts: new Map(), focused: new Map(), nd: new Set([39891]), tsc: new Set([39960]),
  };
  w.receipts.set(39891, rc(39891, hx(39891), { focusedExit: 1, red: { failed: [{ name: 'focused', exit: 1 }, { name: 'baseline-focused', exit: 1 }] }, focusedBaseline: { mine: 2, onMain: 1, newFailures: ['(fail) x'] } }));
  w.focused.set(39891, { swept: true, exit: 1 });
  w.receipts.set(40355, rc(40355, hx(40355), { red: { failed: [{ name: 'changed-tsc', exit: 124 }] } }));
  w.focused.set(40355, { swept: true, exit: 0 });
  for (const n of [39794, 40157, 39960]) w.receipts.set(n, rc(n, hx(n)));

  test('lands the stopgap cases · every refusal has a next owner · no land mail to TC/OP · voice answers from records', async () => {
    const s = mkdtempSync(join(tmpdir(), 'ls-a-')); const posts: string[] = [];
    // 11-26 legacy sticky guard-error row on #39794's head and a closed PR's history (#39114)
    appendLedger(s, { at: '2026-11-26T22:28:00Z', pr: 39794, head: hx(39794), mode: 'live', event: 'refused', cls: 'stale-base-revert', why: 'guard error: Error: git merge-tree --write-tree 3987 1d73 fai' });
    appendLedger(s, { at: '2026-11-26T22:04:11Z', pr: 39114, head: hx(39114), mode: 'live', event: 'refused', cls: 'stale-base-revert', why: 'guard error: …' });
    const d = deps(s, w, posts, { slots: 4 });
    const r = await stewardTick(d, ports(s), cards);
    expect(fileMemory(s).readState()).toMatchObject({ lastTickAt: NOW.toISOString(), ticks: 1 });
    expect(fileAgentMemory(s, 'land-steward', 'TC').readState()).toMatchObject({ lastTickAt: NOW.toISOString(), ticks: 1 });
    expect(BESPOKE_AGENTS['land-steward']).toBeUndefined(); // absorbed into train-manager 12-01 — no agent of its own (door `eln land steward` stays)
    expect(hasBody('land-steward')).toBe(false);
    expect(r.landed).toEqual([39891, 39794, 40157]); // crown first; #39960 tsc-refused at land time
    expect(r.decisions.filter(x => x.action !== 'land').every(x => !!x.next)).toBe(true);
    expect(r.kpi!.refusalsWithoutNext).toEqual([]);
    expect(posts.filter(p => /^(TC|OP) /.test(p))).toEqual([]); // terminal owner: author cards only
    expect(posts.some(p => p.startsWith('RES ') && p.includes('[land-graph · tsc] #39960'))).toBe(true);
    const v = await voiceView(d);
    expect(answer('왜 #39114 안 들어가?', v).text).toContain('열린 PR 목록에 없다');
    expect(answer('#40355 왜 안 들어가?', v).text).toMatch(/tsc-timeout[\s\S]*다음: land-graph \(finisher pregate-retry\)/u);
    const b = answer('지금 막힌 것?', v);
    expect(b.kind).toBe('blocked');
    expect(b.text).toContain('RES · tsc: 1 (#39960)');
    expect(answer('다음 1시간 몇 건?', v).text).toMatch(/^다음 1시간 예상 \d+건/u);
  });
});

describe('seed B — hot-file lane (train manager)', () => {
  test('crown → wait-since-ready order (never createdAt · never the PR number) · one PR per hot file per tick · the rest wait with the graph as next owner', async () => {
    const s = mkdtempSync(join(tmpdir(), 'ls-b-')); const posts: string[] = [];
    const w: World = {
      prs: [mk(40401, { files: ['src/hot.ts'], createdAt: '2026-11-26T20:00:00Z' }), mk(40402, { files: ['src/hot.ts', 'docs/x.md'], createdAt: '2026-11-26T19:00:00Z' }),
        mk(40403, { files: ['src/hot.ts'], title: '\u{1F451} P0 fix', createdAt: '2026-11-27T00:00:00Z' }), mk(40404, { files: ['src/cold.ts'] })],
      receipts: new Map(), focused: new Map(), nd: new Set(), tsc: new Set(),
    };
    for (const p of w.prs) w.receipts.set(p.number, rc(p.number, p.head));
    expect(trainOrder(w.prs, [], NOW.getTime()).map(p => p.number)).toEqual([40403, 40401, 40402, 40404]); // nothing ready yet in the ledger: the input order after the crown
    expect(lanes(w.prs)).toEqual([{ file: 'src/hot.ts', prs: [40401, 40402, 40403] }]);
    const r = await stewardTick(deps(s, w, posts, { slots: 3 }), ports(s), cards);
    expect(r.landed).toEqual([40403, 40404]);
    expect(r.decisions.filter(x => x.cls === 'main-moved-overlap').map(x => [x.pr, x.next?.owner])).toEqual([[40401, 'land-graph'], [40402, 'land-graph']]);
    expect(r.lanes[0]!.file).toBe('src/hot.ts');
  });
});

describe('seed C — KPI breach line (signal diet)', () => {
  test('one channel line per breach key per 30 min · no mail · recovery forgets the key · shadow = plain body, no line', async () => {
    const s = mkdtempSync(join(tmpdir(), 'ls-c-')); const posts: string[] = []; lines.length = 0;
    const w: World = { prs: [mk(40501), mk(40502)], receipts: new Map(), focused: new Map(), nd: new Set(), tsc: new Set() };
    const d = deps(s, w, posts);
    const r1 = await stewardTick(d, ports(s), cards); // nothing landable: lands 0 < 25 (standing 50, 대표 #43536) · landable 0%
    expect(r1.posted.map(l => l.split(' (')[0])).toEqual(['[기차 매니저 · 착지 KPI] 착지 0/h < 25', '[기차 매니저 · 착지 KPI] 착지 가능 0% < 50%']);
    expect(lines).toHaveLength(2);
    await stewardTick(d, ports(s), cards);
    expect(lines).toHaveLength(2); // same window: no repeat
    expect(posts.filter(p => /^(TC|OP) /.test(p))).toEqual([]);
    const later = deps(s, w, posts, { now: () => new Date(NOW.getTime() + 31 * 60_000) });
    await stewardTick(later, ports(s), cards);
    // window passed: the two keys post again · the finisher pregates launched at 09:00 are now 31 min old (p50 > 30)
    expect(lines.slice(2).map(l => l.split(' (')[0])).toEqual(['[기차 매니저 · 착지 KPI] 착지 0/h < 25', '[기차 매니저 · 착지 KPI] 착지 가능 0% < 50%', '[기차 매니저 · 착지 KPI] 마무리 대기 p50 31분 > 30']);
    fileMemory(s).setLevel('shadow', 'TC', 'sim');
    const r4 = await stewardTick(deps(s, w, posts, { now: () => new Date(NOW.getTime() + 70 * 60_000) }), ports(s), cards);
    expect([r4.level, lines.length]).toEqual(['shadow', 5]);
    // SEAT-RENAME-DIRECTOR (#48126): the DIRECTOR seat joined the seats that may change the level · any other seat is refused by name
    expect(() => fileMemory(s).setLevel('off', 'UX', 'x')).toThrow(/^only .+ may change the land-steward level \(got UX\)$/u);
    expect(() => fileMemory(s).setLevel('shadow', 'DIRECTOR', 'sim')).not.toThrow();
  });
});

describe('seed D — policy exception stays mail', () => {
  test('security-4 path without Terra → review-required card still reaches the landing owner', async () => {
    const s = mkdtempSync(join(tmpdir(), 'ls-d-')); const posts: string[] = [];
    const w: World = { prs: [mk(40601, { files: ['src/auth/token.ts'] })], receipts: new Map(), focused: new Map(), nd: new Set(), tsc: new Set() };
    w.receipts.set(40601, rc(40601, hx(40601)));
    const r = await stewardTick(deps(s, w, posts), ports(s), cards);
    expect(r.decisions[0]).toMatchObject({ action: 'wait', cls: 'review-required' });
    expect(posts.some(p => p.startsWith('TC ') && p.includes('review-required'))).toBe(true);
  });
});

describe('LAND-STEWARD-TICK-RECORD — real fire/completion/skip/failure/lock/write-failure & rail-canary land-tick-age', () => {
  const MIN = 60_000;
  const REPO_ROOT = resolve(import.meta.dir, '../..');
  const canaryPack = parseCanaryPack(readFileSync(join(REPO_ROOT, 'graphs', 'policies', 'rail-canary.yaml'), 'utf8')).pack!;
  const landAgeProbe = canaryPack.probes.find(p => p.id === 'land-tick-age')!;

  const canaryAgeMin = (stateRoot: string, nowMs: number): number | null => {
    const raw = JSON.parse(readFileSync(landFiredPath(stateRoot), 'utf8')) as unknown;
    return extractValue(raw, landAgeProbe.read.kind === 'file' ? landAgeProbe.read.json : { path: null, countPresent: null, sum: null, ageOf: 'progressAt' }, nowMs);
  };

  test('in-flight tick prevents false rollback; completion aligns lastTickAt, last-tick.json & fired.json; long unfired stall triggers canary', async () => {
    expect(landAgeProbe.read.kind).toBe('file');
    if (landAgeProbe.read.kind === 'file') {
      expect(landAgeProbe.read.path).toBe('{stateRoot}/land-graph/fired.json');
      expect(landAgeProbe.read.json.ageOf).toBe('progressAt');
    }
    expect(landAgeProbe.failIf.over).toBe(25);

    const s = mkdtempSync(join(tmpdir(), 'ls-tick-rec-1-'));
    const posts: string[] = [];
    const mem = fileMemory(s);
    let clock = NOW.getTime();
    const w: World = { prs: [], receipts: new Map(), focused: new Map(), nd: new Set(), tsc: new Set() };

    // 1) Initial clean tick at T0.
    const r0 = writeLandStewardTickFile(
      stewardHome(s),
      await stewardTick(deps(s, w, posts, { now: () => new Date(clock) }), { memory: mem, channel: () => {} }, cards),
      new Date(clock).toISOString(),
    );
    expect(r0.outcome).toBe('completed');
    expect(mem.readState()).toMatchObject({ lastTickAt: new Date(clock).toISOString(), ticks: 1 });
    expect(JSON.parse(readFileSync(join(stewardHome(s), 'last-tick.json'), 'utf8'))).toMatchObject({
      at: new Date(clock).toISOString(),
      outcome: 'completed',
    });

    // 2) Advance to T0 + 20m, start a slow tick that stays in-flight for 18m (38m since T0, > 25m!).
    clock += 20 * MIN;
    const tFireIso = new Date(clock).toISOString();
    let releaseSweep!: () => void;
    let enteredSweep!: () => void;
    const sweepGate = new Promise<void>(r => { releaseSweep = r; });
    const inSweep = new Promise<void>(r => { enteredSweep = r; });
    const cellSweep = async () => {
      enteredSweep();
      await sweepGate;
      return { version: null, since: tFireIso, scanned: 0, counts: {}, linked: [], unmatched: [] } as never;
    };
    const inFlight = stewardTick(deps(s, w, posts, { now: () => new Date(clock) }), { memory: mem, channel: () => {}, cellSweep }, cards);
    await inSweep;

    // While in-flight at T0 + 38m (18m after fire), fired.json & lastTickAt carry tFireIso → canary age 18m <= 25m (no false rollback).
    clock += 18 * MIN;
    const firedDuring = JSON.parse(readFileSync(landFiredPath(s), 'utf8')) as { at: string; phase: string };
    expect(firedDuring.at).toBe(tFireIso);
    expect(mem.readState().lastTickAt).toBe(tFireIso);
    expect(canaryAgeMin(s, clock)).toBe(18);
    expect((canaryAgeMin(s, clock) ?? 999) > landAgeProbe.failIf.over!).toBe(false);

    // 3) Complete the slow tick at T0 + 40m (20m after fire): all 3 records align to completion time.
    clock += 2 * MIN;
    const tDoneIso = new Date(clock).toISOString();
    releaseSweep();
    const r1 = writeLandStewardTickFile(stewardHome(s), await inFlight, tDoneIso);
    expect(r1.outcome).toBe('completed');
    expect(r1.startedAt).toBe(tFireIso);
    expect(r1.at).toBe(tDoneIso);
    expect(mem.readState()).toMatchObject({ lastTickAt: tDoneIso, ticks: 2 });
    expect(JSON.parse(readFileSync(join(stewardHome(s), 'last-tick.json'), 'utf8'))).toMatchObject({
      at: tDoneIso,
      startedAt: tFireIso,
      outcome: 'completed',
    });
    expect(JSON.parse(readFileSync(landFiredPath(s), 'utf8'))).toMatchObject({
      at: tDoneIso,
      phase: 'completed',
    });

    // 4) Long unfired stall (+26m with no wakes) → canary detects stall (> 25m).
    const stallAge = canaryAgeMin(s, clock + 26 * MIN);
    expect(stallAge).toBe(26);
    expect((stallAge ?? 0) > landAgeProbe.failIf.over!).toBe(true);
  });

  test('repeated skipped and failed ticks never advance fired.json valid time (real stall detected) and leave explicit reasons', async () => {
    const s = mkdtempSync(join(tmpdir(), 'ls-tick-rec-2-'));
    const posts: string[] = [];
    const mem = fileMemory(s);
    let clock = NOW.getTime();
    const t0Iso = new Date(clock).toISOString();
    const w: World = { prs: [], receipts: new Map(), focused: new Map(), nd: new Set(), tsc: new Set() };

    // Initial valid completion at T0.
    writeLandStewardTickFile(
      stewardHome(s),
      await stewardTick(deps(s, w, posts, { now: () => new Date(clock) }), { memory: mem, channel: () => {} }, cards),
      t0Iso,
    );

    // Transient skip at T0 + 10m: last-tick.json keeps reportAt=T0 + lastSkipped; fired.json.at stays T0 (age 10 <= 25).
    clock += 10 * MIN;
    const tSkip1 = new Date(clock).toISOString();
    const rSkip1 = writeLandStewardTickFile(
      stewardHome(s),
      await stewardTick(deps(s, w, posts, { now: () => new Date(clock), listPrs: async () => { throw new Error('gh 503 cooldown'); } }), { memory: mem, channel: () => {} }, cards),
      tSkip1,
    );
    expect(rSkip1.outcome).toBe('skipped');
    expect(rSkip1.skipped).toBe('gh-error');
    expect(rSkip1.reason).toContain('gh 503 cooldown');
    expect(JSON.parse(readFileSync(landFiredPath(s), 'utf8'))).toMatchObject({ at: t0Iso, phase: 'skipped', lastAttemptAt: tSkip1 });
    expect(canaryAgeMin(s, clock)).toBe(10);
    expect(JSON.parse(readFileSync(join(stewardHome(s), 'last-tick.json'), 'utf8'))).toMatchObject({
      outcome: 'skipped',
      reportAt: t0Iso,
      lastSkipped: { at: tSkip1, why: 'No check requested: open pull request list is stale or unavailable: gh 503 cooldown' },
    });

    // Repeated skip at T0 + 28m: fired.json.at STILL stays T0 → canary detects real stall (28 > 25)!
    clock += 18 * MIN;
    await stewardTick(deps(s, w, posts, { now: () => new Date(clock), listPrs: async () => { throw new Error('gh 503 persistent'); } }), { memory: mem, channel: () => {} }, cards);
    expect(JSON.parse(readFileSync(landFiredPath(s), 'utf8'))).toMatchObject({ at: t0Iso, phase: 'skipped' });
    expect(canaryAgeMin(s, clock)).toBe(28);
    expect((canaryAgeMin(s, clock) ?? 0) > landAgeProbe.failIf.over!).toBe(true);

    // Body failure (non-skip) at T0 + 30m: ticks untouched, fired.json.at stays T0, last-tick.json keeps at=T0 + records lastFailed.
    clock += 2 * MIN;
    const tFailIso = new Date(clock).toISOString();
    const failPr = mk(40999);
    const failWorld: World = {
      prs: [failPr],
      receipts: new Map([[40999, rc(40999, failPr.head)]]),
      focused: new Map(),
      nd: new Set(),
      tsc: new Set(),
    };
    const rFail = writeLandStewardTickFile(
      stewardHome(s),
      await stewardTick(
        deps(s, failWorld, posts, { now: () => new Date(clock), receipt: () => { throw new Error('unexpected land crash'); } }),
        { memory: mem, channel: () => {} },
        cards,
      ),
      tFailIso,
    );
    expect(rFail.outcome).toBe('failed');
    expect(rFail.reason).toContain('unexpected land crash');
    expect(mem.readState().ticks).toBe(1);
    expect(JSON.parse(readFileSync(landFiredPath(s), 'utf8'))).toMatchObject({ at: t0Iso, phase: 'failed', lastAttemptAt: tFailIso });
    const tickFileAfterFail = JSON.parse(readFileSync(join(stewardHome(s), 'last-tick.json'), 'utf8')) as { lastFailed?: { at: string; outcome: string; why: string } };
    expect(tickFileAfterFail.lastFailed?.outcome).toBe('failed');
    expect(tickFileAfterFail.lastFailed?.why).toContain('unexpected land crash');
  });

  test('locked ticks and record/write failures are never disguised as healthy completions and carry explicit reasons', async () => {
    const s = mkdtempSync(join(tmpdir(), 'ls-tick-rec-3-'));
    const posts: string[] = [];
    const mem = fileMemory(s);
    const w: World = { prs: [], receipts: new Map(), focused: new Map(), nd: new Set(), tsc: new Set() };

    // 1) Concurrent locked tick: second tick reports outcome='locked' with explicit reason and never overwrites state/last-tick.
    let releaseList!: () => void;
    let enteredList!: () => void;
    const listGate = new Promise<void>(r => { releaseList = r; });
    const inList = new Promise<void>(r => { enteredList = r; });
    const first = stewardTick(
      deps(s, w, posts, { listPrs: async () => { enteredList(); await listGate; return []; } }),
      { memory: mem, channel: () => {} },
      cards,
    );
    await inList;
    const second = writeLandStewardTickFile(
      stewardHome(s),
      await stewardTick(deps(s, w, posts), { memory: mem, channel: () => {} }, cards),
      NOW.toISOString(),
    );
    expect(second.locked).toBe(true);
    expect(second.outcome).toBe('locked');
    expect(second.reason).toContain('lock-held');
    releaseList();
    await first;
    expect(mem.readState().ticks).toBe(1);

    // 2) state.json write failure → outcome='record-failed', recordError & error populated.
    const failingMem = {
      ...mem,
      writeState: () => { throw new Error('ENOSPC: disk full'); },
    };
    const rStateFail = await stewardTick(deps(s, w, posts), { memory: failingMem, channel: () => {} }, cards);
    expect(rStateFail.outcome).toBe('record-failed');
    expect(rStateFail.recordError).toContain('state-write-failed: ENOSPC: disk full');
    expect(rStateFail.error).toContain('state-write-failed');

    // 3) last-tick.json write failure → writeLandStewardTickFile returns outcome='record-failed' with explicit reason.
    const blockedHome = join(mkdtempSync(join(tmpdir(), 'ls-tick-block-')), 'not-a-dir');
    writeFileSync(blockedHome, 'file-blocks-mkdir');
    const rFileFail = writeLandStewardTickFile(blockedHome, { ...rStateFail, error: undefined, recordError: undefined, outcome: 'completed' }, NOW.toISOString());
    expect(rFileFail.outcome).toBe('record-failed');
    expect(rFileFail.recordError).toContain('last-tick-write-failed');
    expect(rFileFail.error).toContain('last-tick-write-failed');

    // 4) fired.json write failure (directory at fired.json path → EISDIR) → surfaced as outcome='record-failed'.
    const sFiredFail = mkdtempSync(join(tmpdir(), 'ls-fired-fail-'));
    mkdirSync(landFiredPath(sFiredFail), { recursive: true });
    const rFiredFail = await stewardTick(deps(sFiredFail, w, posts), { memory: fileMemory(sFiredFail), channel: () => {} }, cards);
    expect(rFiredFail.outcome).toBe('record-failed');
    expect(rFiredFail.recordError).toContain('fired-write-failed');
    expect(rFiredFail.error).toContain('fired-write-failed');
  });

  // LAND-TICK-PROGRESS (12-01 21:1x–12-02 00:1x: 6 healthy builds rolled back — 30–34 min land ticks read as «26 > 25» by `at`).
  test('a 40-minute tick that keeps deciding stays fresh to the canary; a tick hung 26 min with no progress still reads as a stall', async () => {
    const s = mkdtempSync(join(tmpdir(), 'ls-tick-progress-'));
    const posts: string[] = [];
    let clock = Date.parse('2026-12-02T00:00:00Z');
    const fireIso = '2026-12-02T00:00:00.000Z';
    // 20 open PRs · each decision costs 2 minutes of wall time (a slow gh/receipt read) → the tick body runs 40 minutes.
    const prs = Array.from({ length: 20 }, (_, i) => mk(41800 + i, { files: [`src/progress${i}.ts`] }));
    const w: World = { prs, receipts: new Map(), focused: new Map(), nd: new Set(), tsc: new Set() };
    const agesDuring: number[] = [];
    const fireAgesDuring: number[] = [];
    const slowReceipt = () => {
      clock += 2 * MIN;
      const raw = JSON.parse(readFileSync(landFiredPath(s), 'utf8')) as { at: string; phase: string };
      if (raw.phase === 'in-flight') {
        agesDuring.push(canaryAgeMin(s, clock) ?? 999);
        fireAgesDuring.push(Math.round((clock - Date.parse(raw.at)) / MIN));
      }
      return null;
    };
    const r = await stewardTick(deps(s, w, posts, { now: () => new Date(clock), receipt: slowReceipt }), { memory: fileMemory(s), channel: () => {} }, cards);
    expect(r.outcome).toBe('completed');
    expect(agesDuring.length).toBeGreaterThanOrEqual(20);
    // the old source (`at` = fire time) would have read this working tick as a stall well past 25 min
    expect(Math.max(...fireAgesDuring)).toBeGreaterThanOrEqual(38);
    // progressAt: never more than one decision (2 min) behind while the tick works
    expect(Math.max(...agesDuring)).toBeLessThanOrEqual(2);
    expect(agesDuring.every(a => a <= landAgeProbe.failIf.over!)).toBe(true);
    const done = JSON.parse(readFileSync(landFiredPath(s), 'utf8')) as { at: string; progressAt: string; phase: string; startedAt: string };
    expect(done.phase).toBe('completed');
    expect(done.startedAt).toBe(fireIso);
    expect(done.progressAt).toBe(done.at);
    expect(canaryAgeMin(s, clock)).toBe(0);

    // A hung tick: it fires, then waits on one await (the PR list read) for 26 min without a single decision → the canary sees 26 > 25.
    const s2 = mkdtempSync(join(tmpdir(), 'ls-tick-hung-'));
    let clock2 = Date.parse('2026-12-02T01:00:00Z');
    let releaseList!: () => void; let enteredList!: () => void;
    const listGate = new Promise<void>(res => { releaseList = res; });
    const inList = new Promise<void>(res => { enteredList = res; });
    const w2: World = { prs: [], receipts: new Map(), focused: new Map(), nd: new Set(), tsc: new Set() };
    const hung = stewardTick(deps(s2, w2, posts, { now: () => new Date(clock2), listPrs: async () => { enteredList(); await listGate; return []; } }), { memory: fileMemory(s2), channel: () => {} }, cards);
    await inList;
    clock2 += 26 * MIN;
    const raw2 = JSON.parse(readFileSync(landFiredPath(s2), 'utf8')) as { phase: string; progressAt: string };
    expect(raw2.phase).toBe('in-flight');
    expect(raw2.progressAt).toBe('2026-12-02T01:00:00.000Z');
    const hungAge = canaryAgeMin(s2, clock2);
    expect(hungAge).toBe(26);
    expect((hungAge ?? 0) > landAgeProbe.failIf.over!).toBe(true);
    releaseList(); await hung;
  });
});
