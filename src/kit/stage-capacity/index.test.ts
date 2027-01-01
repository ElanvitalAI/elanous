import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { endedPrs } from './output.js';
import { conversionRates, councilMinutes, foldStageTable, metMap, organFlow, parseStageCapacityPolicy, stageTargets, type StageReadings } from './index.js';
import { gatherReadings } from './live.js';
import { loadDoctor, observe } from '../bottleneck-doctor/live.js';

const REPO = resolve(import.meta.dir, '../../..');
const raw = parse(readFileSync(join(REPO, 'graphs/policies/stage-capacity.yaml'), 'utf8')) as Record<string, unknown> & { stages: Record<string, unknown>[] };
// liaison-map rnr A — the shipped map (owners are never literals in the policy)
const map = parse(readFileSync(join(REPO, 'graphs/policies/liaison-map.yaml'), 'utf8')) as { rnr: { domains: Record<string, { A: string | string[] }> } };
const ownerOf = (d: string) => { const a = map.rnr.domains[d]?.A; return typeof a === 'string' ? a : Array.isArray(a) && a.length === 1 ? a[0]! : null; };
const policy = parseStageCapacityPolicy(raw, ownerOf).policy!;
const NOW = Date.parse('2026-12-18T04:00:00.000Z');

const base = (o: Partial<StageReadings> = {}): StageReadings => ({
  claimable: 200, handsWorking: 20, handsLive: 22, idleWithWork: 0, submitsPerHour: 60, pregateGreensPerHour: 40, pregateRedsPerHour: 10,
  flow: { pregate: { running: 0 } }, pregateWaiting: 2, pregateRoom: 3, reviewRequestsPerHour: 40, reviewResultsPerHour: 40, trainTakenPerHour: 35, landsPerHour: 32,
  window: { taken: 200, landed: 160, reviewResults: 240, reviewPassed: 120, pregateDone: 300, pregateGreen: 180, prsEnded: 100, prsLanded: 85, submits: 360, handsWorkingMean: 18 },
  reviewers: [{ reviewer: 'terra', assigned: 5, lastResultAt: NOW - 5 * 60_000 }], ...o,
});

test('DSP minutes distinguish active claims from missing handoffs and preserve unknown staffing', () => {
  const readings = base({ handsLive: null, handOutput: { claimsPerHour: 24, prsPerHour: 0, windowPrs: null } });
  const table = foldStageTable(readings, 30, policy, NOW);
  const row = councilMinutes(table, policy, NOW).find(r => r.kpi === 'hand_prs_per_hour');
  expect(row?.cause).toContain('DSP handoffs/h 0/30 · claims/h 24 · live hands ?');
});

describe('stage-capacity policy', () => {
  test('the shipped policy parses · every owner comes from liaison-map (TC owns the table)', () => {
    expect(parseStageCapacityPolicy(raw, ownerOf).errors).toEqual([]);
    expect(policy.owner).toBe(ownerOf('TC 기술 파이프라인 조율')!);
    expect(policy.stages.map(s => [s.id, s.owner])).toEqual(policy.stages.map(s => [s.id, ownerOf(s.domain) ?? '']));
    expect(policy.council.attendees).toContain(policy.owner);
  });
  test('an unknown domain is refused with its name (no literal owner fallback)', () => {
    const bad = { ...raw, stages: raw.stages.map((s: Record<string, unknown>, i: number) => i === 0 ? { ...s, domain: '없는-영역' } : s) };
    expect(parseStageCapacityPolicy(bad, ownerOf).errors.join(' ')).toContain('«없는-영역»');
  });
});

describe('back-solved targets', () => {
  test('measured rates (6 h) → targets: train = L ÷ success · review = L ÷ pass · greens = L + author rework · new PRs = L ÷ share that lands · hands = (new PRs + author rework) × cycle · claimable = hands × 2', () => {
    const rates = conversionRates(base(), policy);
    expect([rates.train_success.value, rates.review_pass.value, rates.pregate_green.value, rates.hand_pr_cycle_h.value]).toEqual([0.8, 0.5, 0.6, 0.3]);
    expect(stageTargets(30, rates, policy, 100)).toEqual({ land: 30, train: 37.5, review: 60, pregate: 60, impl: 35.3, hands: 20, supply: 40 });
  });
  test('a worse train or review asks for more tries of that stage, and no pass rate asks for more new PRs', () => {
    const at = (window: Partial<StageReadings['window']>) => stageTargets(50, conversionRates(base({ window: { ...base().window, ...window } }), policy), policy, 100);
    const good = at({}), train = at({ landed: 60 }), review = at({ reviewPassed: 48 }), check = at({ pregateGreen: 60 });
    expect([train.impl, review.impl, check.impl]).toEqual([good.impl, good.impl, good.impl]);
    expect(good.impl).toBe(58.8);
    expect(check).toEqual(good); // its row counts passed checks, not tries
    expect([train.train! > good.train!, review.review! > good.review!]).toEqual([true, true]);
    expect([train.review, train.pregate]).toEqual([good.review, good.pregate]);
  });
  test('the table says how many check tries the target takes, and whether the share of PRs that land was read', () => {
    const why = (window: Partial<StageReadings['window']>, id: string) => foldStageTable(base({ window: { ...base().window, ...window } }), 50, policy, NOW).stages.find(s => s.id === id)!.why;
    expect(why({}, 'pregate')).toContain('필요한 검사 시도 166.7/h = 통과 100 ÷ 통과율 0.6(측정 300건)');
    expect(why({ pregateDone: null, pregateGreen: null }, 'pregate')).toContain('통과율 0.6(기본값)');
    expect(why({ prsEnded: null, prsLanded: null }, 'impl')).toContain('착지하는 몫 0.85(기본값)');
    expect(why({ prsRead: 100, prsEnded: 80, prsLanded: 60 }, 'impl')).toContain('착지하는 몫 0.75(측정 80건) · 최근 닫힌 PR 100건 가운데');
    expect(foldStageTable(base({ window: { ...base().window, prsEnded: 80, prsLanded: 60 } }), 50, policy, NOW).stages.find(s => s.id === 'impl')!.target).toBe(66.7);
  });
  test('closed pull requests are counted from GitHub; an answer that fails is not a count', () => {
    const at = (min: number) => new Date(NOW - min * 60_000).toISOString(), git = () => null, pulls = () => [];
    const closed = () => [{ closed_at: at(5), merged_at: at(5) }, { closed_at: at(9), merged_at: null }, { closed_at: at(900), merged_at: at(900) }];
    expect(endedPrs({ pulls, git, closed }, NOW - 6 * 3_600_000, NOW, 1000)).toEqual({ read: 3, ended: 2, landed: 1 });
    // A full page: 90 closed just now, 10 closed weeks ago and only commented on today. The old ones are not among the last closed.
    const mixed = () => Array.from({ length: 100 }, (_, i) => i < 90 ? { closed_at: at(i), merged_at: i % 2 ? at(i) : null, updated_at: at(i) } : { closed_at: at(50_000), merged_at: at(50_000), updated_at: at(90) });
    expect(endedPrs({ pulls, git, closed: mixed }, NOW - 6 * 3_600_000, NOW, 1000)).toEqual({ read: 90, ended: 90, landed: 45 });
    expect(endedPrs({ pulls, git, closed: () => { throw new Error('rate limit'); } }, NOW - 6 * 3_600_000, NOW, 1000)).toBeNull();
    expect(endedPrs({ pulls, git }, NOW - 6 * 3_600_000, NOW, 1000)).toBeNull();
  });
  test('too few samples → the policy default (marked) · out of range → clamped', () => {
    const rates = conversionRates(base({ window: { ...base().window, taken: 2, landed: 2, reviewResults: 100, reviewPassed: 5 } }), policy);
    expect(rates.train_success).toMatchObject({ source: 'default', value: policy.rates.train_success.default });
    expect(rates.review_pass).toMatchObject({ source: 'measured', raw: 0.05, value: policy.rates.review_pass.min, clamped: true });
  });
  test('STAGE-RATE-UNKNOWN: unmeasured or zero-clamped conversion rates set dependent stage targets to null and list them in verdict.unmeasured', () => {
    const zeroAndDefault = foldStageTable(base({
      landsPerHour: 10,
      window: { taken: 102, landed: 0, reviewResults: 28, reviewPassed: 15, pregateDone: 0, pregateGreen: 0, submits: 0, handsWorkingMean: 0 },
    }), 50, policy, NOW);
    expect(zeroAndDefault.rates.train_success).toMatchObject({ source: 'measured', raw: 0, value: 0.3, clamped: true });
    expect(zeroAndDefault.rates.hand_pr_cycle_h).toMatchObject({ source: 'default', raw: null });
    expect(zeroAndDefault.stages.find(s => s.id === 'land')?.target).toBe(50);
    for (const id of ['review'] as const) {
      expect(typeof zeroAndDefault.stages.find(s => s.id === id)?.target).toBe('number');
      expect(zeroAndDefault.verdict.unmeasured).not.toContain(id);
    }
    for (const id of ['train', 'pregate', 'impl', 'hands', 'supply'] as const) {
      expect(zeroAndDefault.stages.find(s => s.id === id)?.target).toBeNull();
      expect(zeroAndDefault.verdict.unmeasured).toContain(id);
    }

    const reviewOnlyUnknown = foldStageTable(base({
      landsPerHour: 10,
      window: { ...base().window, reviewResults: 0, reviewPassed: 0 },
    }), 50, policy, NOW);
    for (const id of ['land', 'train', 'impl'] as const) {
      expect(typeof reviewOnlyUnknown.stages.find(s => s.id === id)?.target).toBe('number');
      expect(reviewOnlyUnknown.verdict.unmeasured).not.toContain(id);
    }
    for (const id of ['review', 'pregate', 'hands', 'supply'] as const) {
      expect(reviewOnlyUnknown.stages.find(s => s.id === id)?.target).toBeNull();
      expect(reviewOnlyUnknown.verdict.unmeasured).toContain(id);
    }
  });
});

describe('staffing from author rework and output', () => {
  test('zero, partial and full failure rework change staffing independently of review throughput', () => {
    const plan = (reviewRework: number) => stageTargets(30, conversionRates(base({ window: { ...base().window, reviewRework } }), policy), policy, 100);
    // 30 / .85 × .3 = 10.6 hand-hours before rework
    expect([plan(0).hands, plan(60).hands, plan(120).hands]).toEqual([11, 16, 20]);
    expect(plan(0).review).toBe(plan(120).review);
  });
  test('repeated author-card failures count across all review attempts, not only successful PRs', () => {
    const readings = base({ window: { ...base().window, reviewResults: 100, reviewPassed: 25, reviewRework: 75 } });
    const rates = conversionRates(readings, policy);
    // 30 landings need 120 reviews; 90 author reworks + 35.3 new PRs.
    expect(stageTargets(30, rates, policy, 100).hands).toBe(38);
  });
  test('legacy reviews without dispositions use observed failures even below the throughput clamp', () => {
    const t = foldStageTable(base({ window: { ...base().window, reviewResults: 100, reviewPassed: 5 } }), 30, policy, NOW);
    expect(t.rates.review_pass.clamped).toBe(true);
    expect(t.aux.review_rework_rate).toBeNull();
    expect(t.aux.hands_demand).toBe(54);
  });
  test('zero live permits a bootstrap step, unknown live leaves demand visible, zero cap freezes expansion', () => {
    const rates = conversionRates(base(), policy);
    expect(stageTargets(30, rates, policy, 0).hands).toBe(2);
    expect(stageTargets(30, rates, policy, null).hands).toBeNull();
    expect(stageTargets(30, rates, { ...policy, rates: { ...policy.rates, headcountExpansionCap: 0 } }, 12).hands).toBe(12);
  });
  test('reject missing, fractional and negative headcount steps', () => {
    for (const cap of [undefined, 1.5, -1]) {
      const rates = { ...(raw.rates as object), headcount_expansion_cap: cap };
      expect(parseStageCapacityPolicy({ ...raw, rates }, ownerOf).policy).toBeNull();
    }
  });
  test('thin review window and absent working time use policy defaults', () => {
    const rates = conversionRates(base({ window: { ...base().window, reviewResults: 2, reviewPassed: 0, reviewRework: 2, handsWorkingMean: 0 } }), policy);
    expect(rates.review_pass.source).toBe('default');
    expect(rates.review_pass.reworkRate).toBeUndefined();
    expect(rates.hand_pr_cycle_h.source).toBe('default');
  });
});

describe('front red', () => {
  test('claimable target = min(back-solved, live hands × cap) — hole ⑧: the loss-multiplied chain no longer inflates supply', () => {
    const rates = conversionRates(base(), policy);
    expect(stageTargets(30, rates, policy, 22).supply).toBe(Math.min(40, 22 * policy.rates.claimableCapPerLiveHand));
  });
  test('S2 shape — review bottleneck: reviews 6/h with 40 GREEN waiting · claimable below the back-solved number → front review (not supply)', () => {
    const t = foldStageTable(base({ landsPerHour: 9, claimable: 30, handsWorking: 38, handsLive: 38, submitsPerHour: 130, pregateGreensPerHour: 80,
      reviewResultsPerHour: 6, reviewWaiting: 40, trainTakenPerHour: 9, trainQueue: 0 }), 30, policy, NOW);
    expect(t.verdict).toMatchObject({ state: 'front', front: 'review' });
    expect(t.stages.find(s => s.id === 'train')).toMatchObject({ below: true, starved: true, red: false });   // downstream of the jam = starved, not red
  });
  test('S4 shape — pregate bottleneck: GREEN 10/h with 30 waiting (oldest 45 min) · room 0 → front pregate · resource request to the guardian', () => {
    const t = foldStageTable(base({ landsPerHour: 8, claimable: 30, handsWorking: 38, handsLive: 38, submitsPerHour: 130, pregateGreensPerHour: 10,
      pregateWaiting: 30, pregateOldestMin: 45, pregateRoom: 0, reviewResultsPerHour: 10, reviewWaiting: 1, trainTakenPerHour: 8, trainQueue: 0 }), 30, policy, NOW);
    expect(t.verdict).toMatchObject({ state: 'front', front: 'pregate' });
    expect(t.requests.map(q => [q.stage, q.kind, q.to])).toEqual([['pregate', 'resource', ownerOf('파이프라인 공급')!]]);
  });
  test('r1n Ⓑ: no below stage has a piled queue → the front-most below stage (the source) is the front red · the rest stay starved', () => {
    const t = foldStageTable(base({ landsPerHour: 7, claimable: 0, handsWorking: 6, handsLive: 6, submitsPerHour: 0, pregateWaiting: 0, reviewWaiting: 0, trainQueue: 0 }), 30, policy, NOW);
    expect(t.verdict).toMatchObject({ state: 'front', front: 'supply' });
    expect(t.verdict.line).toContain('가장 앞 미달');
    expect(t.stages.find(x => x.id === 'supply')).toMatchObject({ red: true, starved: false });
    expect(t.stages.filter(x => x.starved).map(x => x.id)).toEqual(expect.arrayContaining(['impl', 'land']));
  });
  test('lands on target → no verdict (the table is still written)', () => {
    const t = foldStageTable(base({ landsPerHour: 31 }), 30, policy, NOW);
    expect(t.verdict.state).toBe('clear');
    expect(t.owner).toBe(policy.owner);
  });
  test('lands short → the front-most stage below its target with its queue piled, owner from liaison-map', () => {
    const t = foldStageTable(base({ landsPerHour: 7, submitsPerHour: 0, reviewResultsPerHour: 4, claimable: 40, handsWorking: 40, handsLive: 40 }), 30, policy, NOW);
    expect(t.verdict).toMatchObject({ state: 'front', front: 'impl' });
    expect(t.stages.find(s => s.id === 'impl')!.owner).toBe(ownerOf('구현-공급')!);
  });
  test('STAGE-CAPACITY-TRAIN-COUNTS-LANDED: 12-18 16:15 shape — 1 train take/h but 12 lands/h (the single-PR lane loads off the same queue) → the train stage reads 12, never redder than the land', () => {
    const t = foldStageTable(base({ landsPerHour: 12, trainTakenPerHour: 1 }), 30, policy, NOW);
    expect(t.stages.find(s => s.id === 'train')!.value).toBe(12);
    // a lumpy big take still counts as itself (the larger of the two)
    expect(foldStageTable(base({ landsPerHour: 4, trainTakenPerHour: 9 }), 30, policy, NOW).stages.find(s => s.id === 'train')!.value).toBe(9);
    // one side unmeasured → the other one · both unmeasured → unmeasured
    expect(foldStageTable(base({ landsPerHour: 5, trainTakenPerHour: null }), 30, policy, NOW).stages.find(s => s.id === 'train')!.value).toBe(5);
    expect(foldStageTable(base({ landsPerHour: null, trainTakenPerHour: null }), 30, policy, NOW).stages.find(s => s.id === 'train')!.value).toBeNull();
  });
  test('a stage before the would-be front unmeasured → held (never a guess)', () => {
    const t = foldStageTable(base({ landsPerHour: 7, claimable: null, submitsPerHour: 0 }), 30, policy, NOW);
    expect(t.verdict).toMatchObject({ state: 'held', front: null });
    expect(t.verdict.unmeasured).toEqual(['supply', 'judge', 'cheap-check', 'rail-install']);
  });
});

test('cheap-check oldest wait ignores invalid samples and stays unknown without a valid age', () => {
  const mixed = foldStageTable(base({ flow: { 'cheap-check': { queue: 3, waits: [-5, NaN, 12, 315] } } }), 30, policy, NOW);
  expect(mixed.stages.find(s => s.id === 'cheap-check')?.queueAgeMin).toBe(315);
  const invalid = foldStageTable(base({ flow: { 'cheap-check': { queue: 2, waits: [-1, NaN] } } }), 30, policy, NOW);
  expect(invalid.stages.find(s => s.id === 'cheap-check')?.queueAgeMin).toBeNull();
});

test('cheap-check queue distinguishes zero from an unmeasured reading', () => {
  const empty = foldStageTable(base({ flow: { 'cheap-check': { queue: 0, waits: [] } } }), 30, policy, NOW);
  const unknown = foldStageTable(base({ flow: {} }), 30, policy, NOW);
  expect(empty.stages.find(s => s.id === 'cheap-check')).toMatchObject({ queue: 0, queueAgeMin: null, value: null, target: null, red: null });
  expect(unknown.stages.find(s => s.id === 'cheap-check')).toMatchObject({ queue: null, queueAgeMin: null, value: null, target: null, red: null });
  expect(unknown.verdict.unmeasured).toContain('cheap-check');
});

describe('organ KPIs · requests · minutes', () => {
  test('9 idle hands with work · 4 reviews/h · a reviewer with no result for 30 min → DSP · RUN-DOCTOR · REVIEW-LOOP dead reviewer breached · downstream throughput KPIs suppressed', () => {
    const t = foldStageTable(base({ landsPerHour: 7, idleWithWork: 9, handsWorking: 3, handsLive: 12, reviewResultsPerHour: 4,
      reviewers: [{ reviewer: 'terra', assigned: 4, lastResultAt: NOW - 45 * 60_000, openSince: NOW - 40 * 60_000 }, { reviewer: 'grok', assigned: 2, lastResultAt: NOW - 3 * 60_000, openSince: null }] }), 30, policy, NOW);
    expect(organFlow(t, 'DSP', 'idle_with_work')).toEqual({ kpi: 'idle_with_work', dir: 'at_most', value: 9, target: 2 });
    expect(organFlow(t, 'RUN-DOCTOR', 'working_hand_ratio')).toMatchObject({ value: 0.25, target: 1 });
    expect(t.verdict.front).toBe('hands');
    expect(t.organs.filter(o => o.breached).map(o => `${o.actor}.${o.kpi}`)).toEqual(expect.arrayContaining(['DSP.idle_with_work', 'RUN-DOCTOR.working_hand_ratio', 'REVIEW-LOOP.dead_reviewers']));
    // an earlier stage (hands) is the front red → the review loop's and the train manager's throughput KPIs are suppressed (act 0)
    expect(t.organs.filter(o => o.suppressed).map(o => `${o.actor}.${o.kpi}:${o.suppressed}`)).toEqual(expect.arrayContaining(['REVIEW-LOOP.review_throughput:upstream:hands', 'TRAIN-MANAGER.train_throughput:upstream:hands']));
    expect(organFlow(t, 'TRAIN-MANAGER', 'train_throughput')?.value).toBeNull();
    expect(t.reviewers).toEqual({ dead: ['terra'], alive: ['grok'] });
    // hands is the bottleneck (claimable piled in front of it) · the review stage is starved behind it → no review request
    expect(t.requests.filter(q => q.stage === 'review')).toEqual([]);
    const rows = councilMinutes(t, policy, NOW);
    expect(rows.find(r => r.key === 'organ:DSP:idle_with_work')).toMatchObject({ owner: 'DSP', verify: 'probe:file:stage-capacity/latest.json#met.dsp_idle_with_work>=1' });
    expect(metMap(t).dsp_idle_with_work).toBe(0);
  });
});

describe('r1n Ⓒ', () => {
  const life = (rv: NonNullable<StageReadings['reviewers']>) => foldStageTable(base({ landsPerHour: 7, reviewers: rv }), 30, policy, NOW).reviewers;
  test('② a reviewer is dead only when an assignment waited ≥ dead_after_min with no result after it', () => {
    const m = (min: number) => NOW - min * 60_000;
    // just assigned (2 min) though its last result is 3 h old → alive
    expect(life([{ reviewer: 'terra', assigned: 1, lastResultAt: m(180), openSince: m(2) }])).toEqual({ dead: [], alive: ['terra'] });
    // the assignment has waited 31 min with no result after it → dead
    expect(life([{ reviewer: 'terra', assigned: 1, lastResultAt: m(180), openSince: m(31) }])).toEqual({ dead: ['terra'], alive: [] });
    // results only before (the assignment in the window was answered · nothing open) → alive, however old the last result
    expect(life([{ reviewer: 'terra', assigned: 1, lastResultAt: m(90), openSince: null }])).toEqual({ dead: [], alive: ['terra'] });
    // the open clock unmeasured (a caller that does not pass it) → never dead
    expect(life([{ reviewer: 'terra', assigned: 1, lastResultAt: m(90) }])).toEqual({ dead: [], alive: [] });
  });
  test('① an unmeasured KPI (breached null) reaches the door as unmeasured — never its raw value', () => {
    // review queue unmeasured → the review stage cannot be judged → REVIEW-LOOP review_throughput breached null
    const t = foldStageTable(base({ landsPerHour: 7, claimable: 40, handsWorking: 40, handsLive: 40, submitsPerHour: 200, pregateGreensPerHour: 120, reviewResultsPerHour: 4, reviewWaiting: null }), 30, policy, NOW);
    const k = t.organs.find(o => o.actor === 'REVIEW-LOOP' && o.kpi === 'review_throughput')!;
    expect([k.value, k.breached]).toEqual([4, null]);
    expect(organFlow(t, 'REVIEW-LOOP', 'review_throughput')?.value).toBeNull();
  });
});

describe('LAND-KPI-TOTAL-AND-SYSTEM', () => {
  test('E1 · E2: landsPerHour reports all main lands (hand + system) or null when unreadable, keeping systemLandsPerHour separate', async () => {
    const root = mkdtempSync(join(tmpdir(), 'stage-cap-land-kpi-'));
    try {
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      const oldAt = new Date(NOW - 90 * 60_000).toISOString();
      const recentAt = new Date(NOW - 10 * 60_000).toISOString();
      // E1: hour with hand lands only (system 0) → total > 0, system 0
      writeFileSync(join(root, 'land-graph', 'train.jsonl'), JSON.stringify({ at: oldAt, event: 'train.take', prs: [100] }) + '\n');
      const handOnly = gatherReadings(root, NOW, policy, {
        idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null,
        output: { pulls: () => [], git: () => `${'a'.repeat(40)}\tfeat: hand land (#201)\n${'b'.repeat(40)}\tfeat: hand land 2 (#202)\n` },
      });
      expect(handOnly.landsPerHour).toBe(2);
      expect(handOnly.systemLandsPerHour).toBe(0);

      // E2: main land count unreadable → total null (never the system count as a stand-in), system count pinned separately
      writeFileSync(join(root, 'land-graph', 'train.jsonl'), [
        JSON.stringify({ at: oldAt, event: 'train.take', prs: [100] }),
        JSON.stringify({ at: recentAt, event: 'train.landed', pr: 301 }),
        JSON.stringify({ at: recentAt, event: 'train.landed', pr: 302 }),
        JSON.stringify({ at: recentAt, event: 'individual.landed', lane: 'individual', pr: 303 }),
      ].join('\n') + '\n');
      const unreadable = gatherReadings(root, NOW, policy, {
        idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null,
        output: { pulls: () => [], git: () => null },
      });
      expect(unreadable.landsPerHour).toBeNull();
      expect(unreadable.systemLandsPerHour).toBe(3);
      // stage-capacity and bottleneck-doctor read the exact same system_lands_per_hour for the same ledger (train.landed + individual.landed)
      const docFacts = await observe(root, NOW, loadDoctor(), { gitLog: () => ({ status: 1, stdout: '' }), idle: async () => null, jobKindZeroSuccess: async () => [], env: {} });
      expect(docFacts.metrics.lands_per_hour).toBeNull();
      expect(docFacts.metrics.system_lands_per_hour).toBe(3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
