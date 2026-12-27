// PR-ZOMBIE-AGING ⊕ PR-TRIAGE kit — the shipped YAML, the head-age basis, the zombie verdict, fresh supply, local commit times,
// and the PR triage sim edges (absorbs the retired graphs/drafts/draft-cleanup.test.ts: one graph, live, no shadow input).
// Expected values are literals (rule 11): days, PR numbers, classes and stage names written from the scene, not from the kit.
import { describe, expect, test } from 'bun:test';
import { oldFormText } from '../../graph-v2/graph-document.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runGraph } from '../../graph-runner/runner.js';
import { readTriggerDecl } from '../../loops/trigger-registry.js';
import { accountability } from '../supervisor-index/owners.js';
import { scanTsWaitLinesWithoutReason } from '../../../scripts/ratchets/wait-lines-reason.js';
import { greenStatusOf } from '../../cli/land-graph-cli.js';
import {
  agingCard, applyTriage, conflictEvidence, headAtOf, headCommitTimes, isFreshPr, judgePrAging, parsePrAgingPolicy, parsePrTriagePolicy,
  prAgingPolicyPath, splitSupply, triageKpi, triageRows, type TriageEffects, type TriagePr, type TriageRow,
} from './index.js';
import { parseFleetTriagePolicy } from './fleet-triage.js';

const policy = parsePrAgingPolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
const NOW = Date.parse('2026-11-29T02:30:00.000Z');
const daysAgo = (d: number) => NOW - d * 86_400_000;
const H = (n: number) => n.toString(16).padStart(40, '0');

describe('policy (graphs/policies/pr-aging.yaml)', () => {
  test('shipped numbers and signal names', () => {
    // 출처: R-TST16 — the shipped graphs/policies/pr-aging.yaml values pinned as literals (a value change must bite here).
    expect(policy).toEqual({
      supply: { freshHeadMaxDays: 7 },
      conflict: { pregateRedStages: ['merge-main'], landRefusals: ['merge-conflict'] },
      toDraft: { headAgeDays: 7, requireConflict: true, maxPerTick: 20, cardTo: ['author'] }, // 출처: R-TST16 (shipped YAML literal)
      closeProposal: { headAgeDays: 14, requireConflict: true, cardTo: ['author', 'landing-owner'] },
    });
  });
  test('invalid values are refused, never defaulted', () => {
    const text = readFileSync(prAgingPolicyPath(), 'utf8');
    expect(() => parsePrAgingPolicy(text.replace('head_age_days: 14', 'head_age_days: 3'))).toThrow('close_proposal.head_age_days < to_draft.head_age_days');
    expect(() => parsePrAgingPolicy(text.replace('card_to: [author]\n', 'card_to: [everyone]\n'))).toThrow('to_draft.card_to');
    expect(() => parsePrAgingPolicy(text.replace('require_conflict: true', 'require_conflict: yes-please'))).toThrow('to_draft.require_conflict');
  });
});

describe('fleet overlap decision budget', () => {
  test('the shipped fleet policy exposes its decision timeout', () => {
    const fleet = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    expect(fleet.decisionTimeoutMs).toBe(15000);
  });
});

describe('head age basis', () => {
  test('commit time first · updatedAt second · neither = unknown', () => {
    expect(headAtOf(daysAgo(9), '2026-11-28T00:00:00Z')).toEqual({ at: daysAgo(9), source: 'commit' });
    expect(headAtOf(undefined, '2026-11-20T02:30:00.000Z')).toEqual({ at: daysAgo(9), source: 'pr-updated' });
    expect(headAtOf(undefined, undefined)).toBeNull();
  });
  test('fresh = not draft and head ≤ 7 days · unknown age is fresh · a draft is never supply', () => {
    expect(isFreshPr({ draft: false, headAt: { at: daysAgo(7), source: 'commit' } }, policy, NOW)).toBe(true);
    expect(isFreshPr({ draft: false, headAt: { at: daysAgo(8), source: 'commit' } }, policy, NOW)).toBe(false);
    expect(isFreshPr({ draft: false, headAt: null }, policy, NOW)).toBe(true);
    expect(isFreshPr({ draft: true, headAt: { at: daysAgo(1), source: 'commit' } }, policy, NOW)).toBe(false);
  });
});

describe('zombie verdict', () => {
  test('conflict evidence comes only from the named RED step or land refusal class', () => {
    expect(conflictEvidence({ redFailedSteps: ['rules-and-ratchets', 'merge-main'], landRefusals: [] }, policy)).toBe('pregate RED merge-main');
    expect(conflictEvidence({ redFailedSteps: ['focused'], landRefusals: ['merge-conflict'] }, policy)).toBe('land refused merge-conflict');
    expect(conflictEvidence({ redFailedSteps: ['focused', 'changed-tsc'], landRefusals: ['no-receipt', 'stale-head'] }, policy)).toBeNull();
  });
  test('7d ⊕ conflict → to-draft · 14d ⊕ conflict → close proposal (drafts too) · no conflict / unknown age → nothing', () => {
    const at = (d: number) => ({ at: daysAgo(d), source: 'commit' as const });
    const v = judgePrAging([
      { pr: 36001, head: H(1), draft: false, author: 'TC', headAt: at(8), conflict: 'pregate RED merge-main' },
      { pr: 36002, head: H(2), draft: true, author: 'UX', headAt: at(15), conflict: 'land refused merge-conflict' },
      { pr: 36003, head: H(3), draft: false, author: 'TC', headAt: at(30), conflict: null },
      { pr: 36004, head: H(4), draft: false, author: 'TC', headAt: null, conflict: 'pregate RED merge-main' },
      { pr: 36005, head: H(5), draft: false, author: 'MK', headAt: at(6), conflict: 'pregate RED merge-main' },
      { pr: 36006, head: H(6), draft: true, author: 'MK', headAt: at(9), conflict: 'pregate RED merge-main' },
    ], policy, NOW);
    expect(v.map(x => [x.pr, x.stage, x.ageDays])).toEqual([[36002, 'close-proposal', 15], [36001, 'to-draft', 8]]);
    expect(v[1]!.why).toBe('head unchanged 8d ≥ 7d · pregate RED merge-main');
  });
  test('cards say what the author does · the close proposal says code does not close', () => {
    const [d, c] = [
      { pr: 36001, head: H(1), stage: 'to-draft' as const, ageDays: 8, basis: 'commit' as const, conflict: 'x', author: 'TC', why: 'w' },
      { pr: 36002, head: H(2), stage: 'close-proposal' as const, ageDays: 15, basis: 'commit' as const, conflict: 'x', author: 'UX', why: 'w' },
    ];
    expect(agingCard(d, 'feat: x')).toContain('gh pr ready 36001');
    expect(agingCard(c, 'feat: y')).toContain('코드는 닫지 않는다');
  });
});

describe('fresh supply', () => {
  test('stale non-drafts are left out by number; drafts are never supply; no policy = every non-draft', () => {
    const times = new Map([[H(1), daysAgo(2)], [H(2), daysAgo(12)]]);
    const prs = [
      { pr: 40001, head: H(1), draft: false },
      { pr: 37002, head: H(2), draft: false },
      { pr: 36003, head: H(3), draft: false, updatedAt: '2026-11-10T00:00:00Z' },
      { pr: 40004, head: H(4), draft: true },
      { pr: 40005, head: H(5), draft: false },
    ];
    const s = splitSupply(prs, times, policy, NOW);
    expect([[...s.heads.keys()], s.stale]).toEqual([[40001, 40005], [36003, 37002]]);
    expect([...splitSupply(prs, times, null, NOW).heads.keys()]).toEqual([40001, 37002, 36003, 40005]);
  });
});

describe('local commit times (git, no network)', () => {
  test('present heads → committer time · missing head → absent · not a sha → ignored', () => {
    const repo = mkdtempSync(join(tmpdir(), 'pr-aging-git-'));
    const g = (args: string[], env: Record<string, string> = {}) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
    g(['init', '-q']);
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    g(['add', 'a.txt']);
    g(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'a'], { GIT_COMMITTER_DATE: '2026-11-19T02:30:00Z', GIT_AUTHOR_DATE: '2026-11-01T00:00:00Z' });
    const head = g(['rev-parse', 'HEAD']).stdout.trim();
    const t = headCommitTimes(repo, [head, H(99), 'not-a-sha']);
    expect([...t.entries()]).toEqual([[head, Date.parse('2026-11-19T02:30:00Z')]]);
    expect(headCommitTimes('', [head]).size).toBe(0);
  });
});

// ── PR triage (graphs/triggers/pr-triage.yaml) ─────────────────────────────────────────────────────────────────────────
const REPO = join(import.meta.dir, '../../..');
const triage = parsePrTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
const hoursAgo = (h: number) => ({ at: NOW - h * 3_600_000, source: 'commit' as const });
const tp = (pr: number, o: Partial<TriagePr> = {}): TriagePr => ({
  pr, head: H(pr), base: 'main', draft: true, title: `pr ${pr}`, labels: [], headAt: hoursAgo(2), held: false,
  green: null, olderReceipt: false, redSteps: [], landRefusals: [], cell: null, ...o,
});
// The world (11-29 shape, one PR per edge): every class a–e ⊕ the guards around them.
const world: TriagePr[] = [
  tp(101, { green: 'LIGHT_PASS_NOT_FULL_GATE' }),                                  // (a) GREEN draft → ready
  tp(101, { green: 'LIGHT_PASS_NOT_FULL_GATE' }),                                  //     listed twice → classified once
  tp(102),                                                                         // (b) fresh, no receipt → pregate
  tp(103, { redSteps: ['merge-main'], headAt: hoursAgo(3) }),                      // (c) conflict → incident merge-conflict
  tp(104, { landRefusals: ['stale-base-revert'], green: 'GATES_PASS_REVIEW_REQUIRED' }), // (c) stale-base beats its GREEN
  tp(105, { olderReceipt: true, headAt: hoursAgo(30) }),                           // (c) head mismatch → incident stale-head
  tp(106, { draft: false, headAt: hoursAgo(8 * 24) }),                             // (d) 8 d · no cell → close
  tp(107, { headAt: hoursAgo(9 * 24), cell: { id: 'CELL-A', status: 'yellow' } }), // (d) guard: cell in progress → kept
  tp(108, { headAt: hoursAgo(9 * 24), cell: { id: 'CELL-B', status: 'green' } }),  // (d) cell green alone → keep
  tp(109, { headAt: hoursAgo(9 * 24), cell: undefined }),                          // (d) guard: board unreadable → kept
  tp(110, { headAt: hoursAgo(4 * 24) }),                                           // (e) no cell · idle 96 h → candidate
  tp(111, { head: H(999), headAt: hoursAgo(30) }),                                 // (e) duplicate head → candidate
  tp(112, { head: H(999), headAt: hoursAgo(30) }),                                 // (e) duplicate head → candidate
  tp(113, { green: 'LIGHT_PASS_NOT_FULL_GATE', base: 'feature-x' }),               // (c) GREEN off base main → incident
  tp(114, { labels: ['elanous:keep'], green: 'LIGHT_PASS_NOT_FULL_GATE' }),        // keep label → untouched
  tp(115, { draft: false }),                                                       // non-draft → the land graph's
  tp(116, { green: 'GATES_PASS_REVIEW_REQUIRED', headAt: hoursAgo(9 * 24) }),      // GREEN beats inactivity → ready
  tp(117, { green: 'FULL_GATE_FAILED' }),                                          // a status outside green_statuses is no GREEN
];

describe('PR triage policy (graphs/policies/pr-aging.yaml triage:)', () => {
  test('shipped numbers and names', () => {
    // 출처: R-TST16 — the shipped YAML values pinned as literals (a value change must bite here).
    expect(triage).toEqual({
      greenStatuses: ['LIGHT_PASS_NOT_FULL_GATE', 'GATES_PASS_REVIEW_REQUIRED'], readyBase: 'main',
      pregateFreshHours: 24, inactiveDays: 7, candidateIdleHours: 72, closeCellStatuses: ['green', 'done'], keepLabels: ['elanous:keep', 'hold:review', 'elanous:do-not-land'], keepTitleMarkers: ['[verification · do-not-land]', '[hold:review]'],
      incidentSignals: { pregateRedStages: ['merge-main'], landRefusals: ['merge-conflict', 'stale-base-revert'] },
      perRun: { ready: 30, close: 10, pregate: 3 }, pregateJobMaxMin: 75, duplicate: { minFileOverlap: 0.8 },
      kpi: { greenDraftPrsMax: 0, inactivePrsMax: 0, openPrsMax: 150 },
      readyHold: { bodyChars: 6000, markers: expect.any(Array) },
      harvest: { agentBranchPrefixes: ['fleet/', 'capsule/', 'self-impl/'], agentKeepLabels: ['elanous:keep'], idleHours: 2, abandonedHours: 72, proofPaths: expect.any(Array) },
      fleetLabels: ['elanous:fleet'],
      checkCeiling: 20, roomMaxAgeMin: 30, roomLastMaxAgeMin: 60, unmeasuredCeilingShare: 0.5,
    });
    // PR-TRIAGE-DRAFT-HARVEST: what counts as a proof file on a done agent draft
    expect(triage.harvest!.proofPaths.map(m => m.source)).toEqual(['\\.test\\.[cm]?[jt]sx?$', '\\.sim\\.test\\.', '(^|\\/)scenes?\\/', '(^|\\/)sim-world\\/', '\\.contract\\.yaml$']);
    // = the pregate door's AUTO_READY_HOLD (seat-state/RES/tools/pregate.py) · case-insensitive
    expect(triage.readyHold.markers.map(m => `${m.source}/${m.flags}`)).toEqual(['ready\\s*금지/i', 'do[-\\s]?not[-\\s]?ready/i', '\\[hold\\]/i', '\\bWIP\\b/i', 'draft\\s*유지/i']);
  });
  test('invalid values are refused, never defaulted', () => {
    const text = readFileSync(prAgingPolicyPath(), 'utf8');
    expect(() => parsePrTriagePolicy(text.replace('inactive_days: 7', 'inactive_days: soon'))).toThrow('triage.inactive_days');
    expect(() => parsePrTriagePolicy(text.replace('open_prs_max: 150', 'open_prs_max: -1'))).toThrow('triage.kpi.open_prs_max');
    expect(() => parsePrTriagePolicy(text.replace('close_cell_statuses: [green, done]', 'close_cell_statuses: []'))).toThrow('triage.close_cell_statuses');
    expect(() => parsePrTriagePolicy(text.replace('body_chars: 6000', 'body_chars: 0'))).toThrow('triage.ready_hold.body_chars');
    expect(() => parsePrTriagePolicy(text.replace("'\\[hold\\]'", "'[hold'"))).toThrow('triage.ready_hold.markers');
  });
});

describe('PR triage classification (sim edges)', () => {
  test('a landed cell alone is not evidence to close its sibling', () => {
    const row = triageRows([tp(901, { headAt: hoursAgo(9 * 24), cell: { id: 'CELL-X', status: 'green' } })], triage, NOW)[0]!;
    expect(row.cls).toBe('keep');
    expect(row.why).toBe('head 9d unchanged · cell CELL-X green — completion alone does not prove this PR is done');
  });
  test('every open PR gets exactly one class · a–e and the guards', () => {
    const rows = triageRows(world, triage, NOW);
    expect(rows.map(r => [r.pr, r.cls, r.incident ?? null])).toEqual([
      [101, 'ready', null], [102, 'pregate', null], [103, 'incident', 'merge-conflict'], [104, 'incident', 'stale-base-revert'],
      [105, 'incident', 'stale-head'], [106, 'close', null], [107, 'keep', null], [108, 'keep', null], [109, 'keep', null],
      [110, 'candidate', null], [111, 'candidate', null], [112, 'candidate', null], [113, 'incident', 'base-not-main'],
      [114, 'keep', null], [115, 'land', null], [116, 'ready', null], [117, 'pregate', null],
    ]);
    expect(rows.find(r => r.pr === 107)!.why).toBe('head 9d unchanged · cell CELL-A yellow (in progress) — not closed');
    expect(rows.find(r => r.pr === 109)!.why).toBe('head 9d unchanged · board unreadable — cell status unknown, not closed');
    expect(rows.find(r => r.pr === 108)!.why).toBe('head 9d unchanged · cell CELL-B green — completion alone does not prove this PR is done');
    expect(rows.find(r => r.pr === 111)!.why).toBe('no cell · same head as another open PR');
  });

  test('a fleet label preserves every separate keep label', () => {
    const green = { green: 'LIGHT_PASS_NOT_FULL_GATE' as const, held: false };
    const fleet = tp(201, { ...green, labels: ['elanous:fleet'], headRef: 'fleet/implement-201' });
    const mixedKeep = tp(202, { ...green, labels: ['elanous:fleet', 'elanous:keep'], headRef: 'fleet/implement-202' });
    const hold = tp(203, { ...green, labels: ['elanous:fleet', 'hold:review'], headRef: 'fleet/implement-203' });
    const doNot = tp(204, { ...green, labels: ['elanous:fleet', 'elanous:do-not-land'], headRef: 'fleet/implement-204' });
    const human = tp(205, { ...green, labels: ['elanous:keep'], headRef: 'person/keep-205' });
    const rows = triageRows([fleet, mixedKeep, hold, doNot, human], triage, NOW);
    expect(rows.map(r => [r.pr, r.cls])).toEqual([[201, 'ready'], [202, 'keep'], [203, 'keep'], [204, 'keep'], [205, 'keep']]);
    expect(rows.find(r => r.pr === 203)!.why).toBe('label hold:review');
    expect(rows.find(r => r.pr === 204)!.why).toBe('label elanous:do-not-land');
    expect(triageKpi([fleet, mixedKeep, hold, doNot, human], triage, NOW).green_draft_prs).toBe(1);
  });

  test('KPI before and after the run · breaches name the KPI over its policy maximum', () => {
    expect(triageKpi(world, triage, NOW)).toEqual({ green_draft_prs: 2, inactive_prs: 5, open_prs: 17, breaches: ['green_draft_prs', 'inactive_prs'] });
    expect(triageKpi(world, triage, NOW, { readied: [101, 116], closed: [106, 108] })).toEqual({ green_draft_prs: 0, inactive_prs: 3, open_prs: 15, breaches: ['inactive_prs'] });
    expect(triageKpi([tp(1)], triage, NOW).breaches).toEqual([]);
  });

  const fake = (o: { failReady?: number[] } = {}) => {
    const calls: string[] = []; const incidentRows: TriageRow[][] = [];
    const fx: TriageEffects = {
      ready: n => { calls.push(`ready ${n}`); if (o.failReady?.includes(n)) throw new Error('gh: secondary rate limit'); return { ok: true }; },
      close: (n, c) => { calls.push(`close ${n} · ${c}`); return { ok: true }; },
      launchPregate: n => { calls.push(`pregate ${n}`); return { ok: true, pid: 4242, log: `/tmp/${n}.log` }; },
      alive: () => true,
      incidents: rows => { incidentRows.push([...rows]); return { opened: rows.map(r => `pr-${r.pr}-${r.incident}`), open: rows.length }; },
    };
    return { fx, calls, incidentRows };
  };

  test('one action per PR · cases batched · a second run does not repeat the pregate or open anything twice', () => {
    const rows = triageRows(world, triage, NOW);
    const f = fake();
    const r1 = applyTriage(rows, triage, f.fx, {}, new Date(NOW));
    expect(f.calls).toEqual([
      'ready 101', 'pregate 102',
      'close 106 · [train-manager · PR triage] closed — head 8d unchanged ≥ 7d · no cell · no same-head GREEN. Reopen to keep it: merge origin/main → push → pregate --light → gh pr ready 106.',
      'ready 116', 'pregate 117',
    ]);
    expect(f.incidentRows.map(b => b.map(r => r.pr))).toEqual([[103, 104, 105, 113]]);
    expect(r1.acts.map(a => [a.pr, a.state])).toEqual([[101, 'readied'], [102, 'launched'], [106, 'closed'], [116, 'readied'], [117, 'launched'],
      [103, 'case'], [104, 'case'], [105, 'case'], [113, 'case']]);
    expect(new Set(r1.acts.map(a => a.pr)).size).toBe(r1.acts.length); // duplicate handling 0
    expect(Object.keys(r1.jobs)).toEqual([`102@${H(102)}`, `117@${H(117)}`]);
    // second run on the same heads (the pregate still running): no second launch
    const f2 = fake();
    const r2 = applyTriage(rows, triage, f2.fx, r1.jobs, new Date(NOW + 600_000));
    expect(f2.calls.filter(c => c.startsWith('pregate'))).toEqual([]);
    expect(r2.acts.filter(a => a.cls === 'pregate').map(a => [a.pr, a.state])).toEqual([[102, 'running'], [117, 'running']]);
  });

  test('per-run caps defer the rest · a gh failure fails one PR and the run goes on · a moved head drops its job', () => {
    const capped = { ...triage, perRun: { ready: 1, close: 1, pregate: 1 } };
    const rows = triageRows(world, triage, NOW);
    const f = fake({ failReady: [101] });
    const r = applyTriage(rows, capped, f.fx, { [`555@${H(555)}`]: { pr: 555, head: H(555), at: '2026-11-28T00:00:00.000Z', pid: 1 } }, new Date(NOW));
    expect(r.acts.filter(a => a.cls !== 'incident').map(a => [a.pr, a.state])).toEqual([[101, 'failed'], [102, 'launched'], [106, 'closed'], [116, 'readied'], [117, 'deferred']]);
    expect(r.acts.find(a => a.pr === 101)!.why).toContain('gh: secondary rate limit');
    expect(Object.keys(r.jobs)).toEqual([`102@${H(102)}`]);
  });

  test('no incident policy → incident rows fail visibly (never silently dropped)', () => {
    const f = fake();
    const r = applyTriage(triageRows([tp(103, { redSteps: ['merge-main'] })], triage, NOW), triage, { ...f.fx, incidents: () => null }, {}, new Date(NOW));
    expect(r.acts.map(a => [a.pr, a.state, a.why])).toEqual([[103, 'failed', 'draft · merge-conflict on this head · no incident policy']]);
  });
});

describe('same-head GREEN receipt (PREGATE-GREEN/<PR>-<head12>-<host>/SUMMARY.json)', () => {
  test('status of the same head only · head inside receipt.json must match · another PR or head = none', () => {
    const root = mkdtempSync(join(tmpdir(), 'pr-triage-green-'));
    const put = (name: string, pr: number, head: string, status: string) => {
      mkdirSync(join(root, name), { recursive: true });
      writeFileSync(join(root, name, 'receipt.json'), JSON.stringify({ pr, head, status, steps: [] }));
      writeFileSync(join(root, name, 'SUMMARY.json'), JSON.stringify({ status, head }));
      return join(root, name);
    };
    const head = 'a'.repeat(40); const other = 'b'.repeat(40);
    const dirs = [put(`40877-${head.slice(0, 12)}-host-a`, 40877, head, 'LIGHT_PASS_NOT_FULL_GATE'), put(`40877-${other.slice(0, 12)}-host-a`, 40877, other, 'GATES_PASS_REVIEW_REQUIRED'),
      put(`40877-${'c'.repeat(12)}-host-b`, 40877, other, 'LIGHT_PASS_NOT_FULL_GATE')];
    expect(greenStatusOf(dirs, 40877, head)).toBe('LIGHT_PASS_NOT_FULL_GATE');
    expect(greenStatusOf(dirs, 40877, 'c'.repeat(40))).toBeNull(); // folder says ccc… but receipt.json says bbb… → head mismatch
    expect(greenStatusOf(dirs, 40878, head)).toBeNull();
  });
});

describe('graph graphs/triggers/pr-triage.yaml (live · one owner)', () => {
  const graph = join(REPO, 'graphs/triggers/pr-triage.yaml');
  const run = async (count: { stdout: string; exitCode: number }) => {
    const root = mkdtempSync(join(tmpdir(), 'pr-triage-graph-'));
    const seen: string[] = [];
    const res = await runGraph(graph, { deps: { root, runBash: async (_command, opts) => {
      const node = (JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { nodeId: string }).nodeId;
      seen.push(node);
      return node === 'count' ? { ...count, stderr: '' } : { stdout: '{"outcome":"ok"}', stderr: '', exitCode: 0 };
    } } });
    return { path: res.path, status: res.status, seen };
  };
  test('count due → run · idle → done without acting · count failure → failed', async () => {
    expect(await run({ stdout: '{"outcome":"due","kpi":{"green_draft_prs":68}}', exitCode: 0 })).toEqual({ path: ['count', 'run', 'done'], status: 'done', seen: ['count', 'run'] });
    expect(await run({ stdout: '{"outcome":"idle"}', exitCode: 0 })).toEqual({ path: ['count', 'done'], status: 'done', seen: ['count'] });
    expect((await run({ stdout: '', exitCode: 1 })).status).toBe('failed');
  });
  test('the recipes call the land triage CLI · no shadow / dry / legacy anywhere in the graph or its recipes', () => {
    const recipes = parse(readFileSync(join(REPO, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>;
    expect(recipes['pr-triage-count']!.command).toContain('land triage count --json');
    expect(recipes['pr-triage-run']!.command).toContain('land triage run --json');
    const text = [oldFormText(readFileSync(graph, 'utf8'), graph), recipes['pr-triage-count']!.command, recipes['pr-triage-run']!.command].join('\n');
    for (const word of ['shadow', 'dry', 'legacy', 'cutover', 'mode']) expect(text.toLowerCase().includes(word)).toBe(false);
  });
  test('trigger declaration parses · D18 pair with loop:pr-lead (owner and its three KPIs)', () => {
    const decl = readTriggerDecl('graphs/triggers/pr-triage.yaml', REPO);
    expect([decl.graphId, decl.owner, decl.supervisor, decl.legacy, decl.condition?.maxWaitMin]).toEqual(['pr-triage', 'PR-LEAD', 'pr-lead', undefined, 1440]);
    const a = accountability(REPO);
    expect(a.detectors.find(d => d.graph === 'pr-triage')).toEqual({ graph: 'pr-triage', file: 'graphs/triggers/pr-triage.yaml', owner: 'pr-lead', ok: true, why: 'supervises: pr-triage' });
    expect(a.unownedDetectors.includes('pr-triage')).toBe(false);
  });
  test('triage-run wait calls carry reason comments recognized by wait-lines-reason', () => {
    const file = join(REPO, 'src/kit/pr-aging/triage-run.ts');
    expect(scanTsWaitLinesWithoutReason(readFileSync(file, 'utf8'), file)).toEqual([]);
  });
});
