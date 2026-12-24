// SIM-WORLD judging pack — SIM-WORLD-JUDGING (JUDGE-LOAD-REDUCTION §0e J1~J10):
// Exercises real judging, land-graph, hold-ledger, llm-route, fleet-audit, and auto-cell primitives
// with independent literal expectations across seeds >= 5 and both engines (legacy & graph).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { patchIdOf, reuseByPatchId } from '../../../cli/land-graph-cli.js';
import { addHold, expireDue, JUDGING_POLICY_PATH, readHolds } from '../../../hold-ledger/hold-ledger.js';
import { planTick } from '../../../judge-butler/body.js';
import { judgeCell, security4Hits, signWithoutE4, type PrFacts } from '../../../judge-butler/done-when.js';
import { emptyState } from '../../../judge-butler/memory.js';
import { emptyAuditMemory, healPlan, judgeFleet, type FleetPolicy, type FleetReading } from '../../../kit/fleet-audit/index.js';
import { assessSimEvidence } from '../../../kit/requirement-judge/sim-evidence.js';
import { loadAutoCellPolicy, planAutoCell } from '../../../land-graph/auto-cell.js';
import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { judgeReviewEnd } from '../../../llm-route/review-start.js';
import { DEFAULT_ROUTE_POLICY } from '../../../llm-route/route-store.js';
import { decideRoute, reportResult } from '../../../llm-route/router.js';
import { fakeWorld } from '../llm-route/scenarios.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);

function landFacts(path: string): Facts {
  return {
    pr: { number: 124, head: HEAD, base: 'main', draft: false, state: 'OPEN', title: 'sim', author: 'sim', files: [path] },
    receipt: { dir: '/isolated/receipt', head: HEAD, host: 'sim', focused: ['test'], rawDir: '/isolated/raw' },
    focused: { pass: 1, fail: 0 },
    olderReceiptHead: null,
    hold: null,
    security: [],
    landedBefore: false,
  };
}

function boundPrFacts(pr: number, cellId: string, over: Partial<PrFacts> = {}): PrFacts {
  return {
    pr,
    merged: true,
    landedHead: HEAD,
    files: ['src/ui/panel.ts'],
    securityFindings: [],
    receipt: { head: HEAD, dir: '/isolated/receipt', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 },
    binding: { declared: [cellId], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
    ...over,
  };
}

// Real, isolated git history; never touches the caller's repo or refs.
function patchFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'judging-patch-'));
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.ts'), 'a=1\n');
  writeFileSync(join(dir, 'b.ts'), 'b=1\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('checkout', '-qb', 'pr');
  writeFileSync(join(dir, 'a.ts'), 'a=2\n');
  git('commit', '-qam', 'change');
  const old = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  writeFileSync(join(dir, 'b.ts'), 'b=2\n');
  git('commit', '-qam', 'advance');
  git('update-ref', 'refs/remotes/origin/main', 'main');
  git('checkout', '-q', 'pr');
  git('merge', '-q', '--no-edit', 'main');
  const merged = git('rev-parse', 'HEAD');
  writeFileSync(join(dir, 'a.ts'), 'a=3\n');
  git('commit', '-qam', 'author change');
  return { dir, old, merged, changed: git('rev-parse', 'HEAD') };
}

async function patchScenario(ctx: Parameters<SimWorldScenario['run']>[0], kind: 'J1' | 'J2') {
  const f = patchFixture();
  try {
    const target = kind === 'J1' ? f.merged : f.changed;
    const receipt = { dir: '/isolated/receipt', head: f.old, host: 'sim', focused: ['a.test.ts'], rawDir: '', focusedExit: 0 };
    const reused = reuseByPatchId([receipt], target, (s) => patchIdOf(f.dir, s));
    const judgeOutcome = judgeCell(
      { id: kind, status: 'yellow', evidence: 'PR #124' },
      new Map([[124, boundPrFacts(124, kind, {
        landedHead: target,
        receipt: reused ? { head: target, reusedFrom: f.old, dir: receipt.dir, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 } : null,
        olderReceiptHead: reused ? null : f.old,
      })]]),
    ).kind;
    const actual = { samePatch: patchIdOf(f.dir, f.old) === patchIdOf(f.dir, target), reused: reused !== null, verdict: judgeOutcome };
    const expected = kind === 'J1'
      ? { samePatch: true, reused: true, verdict: 'sign' }
      : { samePatch: false, reused: false, verdict: 'missing' };
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    ctx.recorder.event('judging:patch-reuse', { seed: ctx.seed, engine: ctx.engine, kind, actual, expected, ok });
    return ok ? { ok: true as const } : { ok: false as const, reason: `${kind} patch reuse mismatch`, diff: `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}` };
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'J1',
    title: 'Merge-main only head reuses same patch-id receipt and signs',
    async run(ctx) { return patchScenario(ctx, 'J1'); },
  },
  {
    id: 'J2',
    title: 'Author change alters patch-id, blocks reuse, and requires fresh pregate',
    async run(ctx) { return patchScenario(ctx, 'J2'); },
  },
  {
    id: 'J3',
    title: 'Baseline main focused failure signs/lands; head-only new failure stays yellow/refused',
    async run(ctx) {
      const base = landFacts('src/ui/panel.ts');
      const focused = { pass: 5, fail: 1 };
      const baseline = { mine: 1, onMain: 1, newFailures: [] as string[] }; // 출처: 내부 문서 `JUDGE-LOAD-REDUCTION` §0e J3
      const cases = [
        { ...base, focused, receipt: { ...base.receipt!, focusedBaseline: baseline } },
        { ...base, focused, receipt: { ...base.receipt!, focusedBaseline: { ...baseline, newFailures: ['head only'] } } },
        { ...base, focused, receipt: { ...base.receipt!, focusedBaseline: undefined } },
      ];
      const landActual = cases.map((f) => { const d = decide(f); return { action: d.action, cls: d.cls ?? null }; });
      const judgeMainOnly = judgeCell(
        { id: 'J3', status: 'yellow', evidence: 'PR #124' },
        new Map([[124, boundPrFacts(124, 'J3', { receipt: { head: HEAD, dir: '/isolated/receipt', focusedFiles: 1, focused: { pass: 5, fail: 1 }, focusedExit: 1, focusedBaseline: baseline } })]]),
      ).kind;
      const judgeNewFail = judgeCell(
        { id: 'J3', status: 'yellow', evidence: 'PR #124' },
        new Map([[124, boundPrFacts(124, 'J3', { receipt: { head: HEAD, dir: '/isolated/receipt', focusedFiles: 1, focused: { pass: 5, fail: 1 }, focusedExit: 1, focusedBaseline: { ...baseline, newFailures: ['head only'] } } })]]),
      ).kind;
      const actual = { land: landActual, judgeMainOnly, judgeNewFail };
      const expected = {
        land: [
          { action: 'land', cls: null },
          { action: 'refuse', cls: 'baseline-failing-focused' },
          { action: 'refuse', cls: 'baseline-failing-focused' },
        ],
        judgeMainOnly: 'sign',
        judgeNewFail: 'missing',
      };
      const ok = JSON.stringify(actual) === JSON.stringify(expected);
      ctx.recorder.event('judging:focused-baseline', { seed: ctx.seed, engine: ctx.engine, actual, expected, ok });
      return ok ? { ok: true } : { ok: false, reason: 'J3 baseline mismatch', diff: `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}` };
    },
  },
  {
    id: 'J4',
    title: 'Non-security FAIL and test/doc files do not block; executable security-4 paths bind',
    async run(ctx) {
      const checks: ReadonlyArray<readonly [string, readonly string[]]> = [
        ['src/auth/login.ts', ['auth:src/auth/login.ts']],
        ['src/secret/vault.ts', ['secret:src/secret/vault.ts']],
        ['src/pty/runner.ts', ['remote-exec:src/pty/runner.ts']],
        ['src/disk-steward/purge.ts', ['destroy:src/disk-steward/purge.ts']],
        ['src/auth/login.test.ts', []],
        ['src/auth/__fixtures__/login.ts', []],
        ['docs/auth/login.md', []],
        ['src/ui/card.ts', []],
      ];
      for (const [path, expected] of checks) {
        const actual = security4Hits([path]);
        const ok = JSON.stringify(actual) === JSON.stringify(expected);
        ctx.recorder.event('judging:security4', { seed: ctx.seed, engine: ctx.engine, path, actual, expected, ok });
        if (!ok) return { ok: false, reason: 'J4 security boundary mismatch', diff: `${path}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}` };
      }
      const terra = { verdict: 'FAIL', securityFindings: [] as string[] };
      const paths = ['src/ui/panel.ts', 'src/auth/login.ts', 'src/auth/login.test.ts'];
      const land = paths.map((path) => { const d = decide({ ...landFacts(path), terra }); return { action: d.action, cls: d.cls ?? null }; });
      const landExpected = [{ action: 'land', cls: null }, { action: 'wait', cls: 'review-required' }, { action: 'land', cls: null }];
      const landOk = JSON.stringify(land) === JSON.stringify(landExpected);
      ctx.recorder.event('judging:terra-land', { seed: ctx.seed, engine: ctx.engine, paths, actual: land, expected: landExpected, ok: landOk });
      if (!landOk) return { ok: false, reason: 'J4 land decision mismatch', diff: `got ${JSON.stringify(land)}, expected ${JSON.stringify(landExpected)}` };

      const cell = { id: 'J4', status: 'yellow', evidence: 'PR #124' };
      const base = boundPrFacts(124, 'J4');
      const kind = (facts: PrFacts) => judgeCell(cell, new Map([[124, facts]])).kind;
      const actual = [
        kind(base),
        kind({ ...base, files: ['src/auth/login.ts'] }),
        kind({ ...base, files: ['src/auth/login.test.ts'] }),
        kind({ ...base, securityFindings: ['open security finding'] }),
      ];
      const expected = ['sign', 'security', 'sign', 'security'];
      const ok = JSON.stringify(actual) === JSON.stringify(expected);
      ctx.recorder.event('judging:security-verdicts', { seed: ctx.seed, engine: ctx.engine, actual, expected, ok });
      return ok ? { ok: true } : { ok: false, reason: 'J4 judgment mismatch', diff: `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}` };
    },
  },
  {
    id: 'J5',
    title: 'Sim-scene criterion without receipt stays yellow for E4; non-sim criterion signs with E4 deferred',
    async run(ctx) {
      const facts = boundPrFacts(123, 'J5');
      const cell = { id: 'J5', status: 'yellow', evidence: 'PR #123' };
      const verdict = judgeCell(cell, new Map([[123, facts]]));
      const missing = judgeCell(cell, new Map([[123, { ...facts, receipt: null }]]));
      const stale = judgeCell(cell, new Map([[123, { ...facts, receipt: { ...facts.receipt!, head: OTHER_HEAD } }]]));
      const failed = judgeCell(cell, new Map([[123, { ...facts, receipt: { ...facts.receipt!, focused: { pass: 1, fail: 1 } } }]]));

      const simIndex = new Map<string, string>([['J1', 'judging']]);
      const simNeeded = assessSimEvidence(
        { cellId: 'J5-SIM', criterion: '시뮬 월드 장면 J1 시드 5 통과', prs: [{ pr: 123, head: HEAD }], e4Line: null },
        { summaries: [], index: simIndex },
      );
      const simNotNeeded = assessSimEvidence(
        { cellId: 'J5-PLAIN', criterion: 'unit test passes', prs: [{ pr: 123, head: HEAD }], e4Line: null },
        { summaries: [], index: simIndex },
      );

      const actual = {
        verdict: verdict.kind,
        withoutE4: signWithoutE4(verdict),
        missing: missing.kind,
        stale: stale.kind,
        failed: failed.kind,
        simNeeded: simNeeded.need,
        simNotNeeded: simNotNeeded.need,
      };
      const expected = {
        verdict: 'sign',
        withoutE4: true,
        missing: 'missing',
        stale: 'missing',
        failed: 'missing',
        simNeeded: 'missing',
        simNotNeeded: 'none',
      };
      const ok = JSON.stringify(actual) === JSON.stringify(expected);
      ctx.recorder.event('judging:e4-boundary', { seed: ctx.seed, engine: ctx.engine, actual, expected, ok });
      return ok ? { ok: true } : { ok: false, reason: 'J5 E4 boundary mismatch', diff: `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}` };
    },
  },
  {
    id: 'J6',
    title: 'Malformed/ID-less HOLD refused; expired HOLD auto-expires and escalates to L0 OP',
    async run(ctx) {
      const dir = mkdtempSync(join(tmpdir(), 'sim-judging-j6-'));
      try {
        const t0 = new Date('2026-12-01T00:00:00.000Z');
        let missingScopeRefused = false;
        try {
          addHold(dir, { owner: 'JUD', by: 'JUD', cells: [], reason: 'no scope', unlock: 'green:J6' }, { now: t0, fact: null });
        } catch {
          missingScopeRefused = true;
        }
        let missingUnlockRefused = false;
        try {
          addHold(dir, { owner: 'JUD', by: 'JUD', cells: ['J6'], reason: 'no unlock', unlock: '   ' }, { now: t0, fact: null });
        } catch {
          missingUnlockRefused = true;
        }

        // Valid HOLD created with 60m TTL -> expires at +90m via expireDue.
        const added = addHold(dir, { owner: 'JUD', by: 'JUD', cells: ['J6'], reason: 'window', unlock: 'green:J6', ttlMs: 60 * 60_000 }, { now: t0, fact: null });
        const tPlus90m = new Date(t0.getTime() + 90 * 60_000);
        const expiredRows = expireDue(dir, { by: 'JUDGE-BUTLER' }, { now: tPlus90m, fact: null });

        // Active wildcard HOLD unanswered past grace -> planTick escalates HOLD.
        const longT0 = new Date('2026-12-01T00:00:00.000Z');
        const activeHold = addHold(dir, { owner: 'JUD', by: 'JUD', cells: ['*'], reason: 'wide', unlock: 'green:J6', ttlMs: 120 * 60_000 }, { now: longT0, fact: null });
        const state = emptyState();
        state.sent[`propose:${activeHold.id}:0`] = new Date('2026-12-01T00:05:00.000Z').toISOString();
        const planned = planTick({
          now: new Date('2026-12-01T00:45:00.000Z'),
          version: '0.4.1',
          actable: true,
          cells: [],
          prFacts: new Map(),
          holds: [activeHold],
          blocks: [
            { by: 'HAND-01', on: 'JUD', cell: 'C1', reason: `waiting on ${activeHold.id}`, at: '2026-12-01T00:02:00.000Z' },
            { by: 'HAND-02', on: 'JUD', cell: 'C2', reason: `waiting on ${activeHold.id}`, at: '2026-12-01T00:02:00.000Z' },
            { by: 'HAND-03', on: 'JUD', cell: 'C3', reason: `waiting on ${activeHold.id}`, at: '2026-12-01T00:02:00.000Z' },
          ],
          hands: [],
        }, state);

        const actual = {
          missingScopeRefused,
          missingUnlockRefused,
          addedId: added.id,
          expiredIds: expiredRows.map((r) => r.id),
          hasHoldEscalate: planned.actions.some((a) => a.kind === 'escalate-hold' && a.hold === activeHold.id),
        };
        const expected = {
          missingScopeRefused: true,
          missingUnlockRefused: true,
          addedId: 'H-1',
          expiredIds: ['H-1'],
          hasHoldEscalate: true,
        };
        const ok = JSON.stringify(actual) === JSON.stringify(expected);
        ctx.recorder.event('judging:hold-boundary', { seed: ctx.seed, engine: ctx.engine, actual, expected, ok });
        return ok ? { ok: true } : { ok: false, reason: 'J6 HOLD boundary mismatch', diff: `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}` };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    id: 'J7',
    title: 'Double Terra overload retries permitted route, skips hot Grok (>=70%) to waiver, GLM 0',
    async run(ctx) {
      const reviewEntries = DEFAULT_ROUTE_POLICY.uses.review!.order
        .map((id) => ({ id, def: DEFAULT_ROUTE_POLICY.routes[id]! }))
        .filter(({ def }) => def.provider === 'codex' && !def.accounts.includes('default'));
      const [firstEntry, secondEntry] = reviewEntries;
      const firstAcc = `${firstEntry!.def.provider}:${firstEntry!.def.accounts[0]!}` as `${string}:${string}`;
      const secondAcc = `${secondEntry!.def.provider}:${secondEntry!.def.accounts[0]!}` as `${string}:${string}`;
      // Exercise the Grok fallback/waiver contract with alternate AGY routes unavailable.
      const policy = { ...DEFAULT_ROUTE_POLICY, uses: { ...DEFAULT_ROUTE_POLICY.uses, review: {
        ...DEFAULT_ROUTE_POLICY.uses.review!,
        order: DEFAULT_ROUTE_POLICY.uses.review!.order.filter(id => DEFAULT_ROUTE_POLICY.routes[id]?.provider !== 'agy'),
      } } };
      const make = (grok: number) => fakeWorld(ctx.seed, {
        'codex:default': 96,
        [firstAcc]: 40,
        [secondAcc]: 40,
        'claude:default': 'error',
        'grok:default': grok,
        'zai:plan-5h': 0,
        'zai:plan-week': 0,
      }, policy);
      const ref = '124@aaaaaaaaaaaa';
      const cold = make(20);
      const first = decideRoute(cold.ports, 'review', { ref });
      reportResult(cold.ports, first.route!, { ok: false, error: 'server_is_overloaded', ref });
      cold.advance(60_000);
      const second = decideRoute(cold.ports, 'review', { ref, exclude: [first.route!] });
      reportResult(cold.ports, second.route!, { ok: false, error: 'server_is_overloaded', ref });
      cold.advance(60_000);
      const fallback = decideRoute(cold.ports, 'review', { ref, exclude: [first.route!, second.route!] });

      const hot = make(75);
      reportResult(hot.ports, firstEntry!.id, { ok: false, error: 'server_is_overloaded', ref });
      reportResult(hot.ports, secondEntry!.id, { ok: false, error: 'server_is_overloaded', ref });
      const blocked = decideRoute(hot.ports, 'review', { ref });
      const end = judgeReviewEnd({ headAtStart: HEAD, headNow: HEAD, text: 'server_is_overloaded', result: null });

      const glmUsed = [first.route, second.route, fallback.route, blocked.route].some((r) => !!r && /glm|zai/i.test(r));
      const actual = {
        first: first.route,
        second: second.route,
        fallback: fallback.route,
        fallbackEngine: fallback.def?.engine ?? null,
        hot: blocked.route,
        hotVia: blocked.via,
        glmUsed,
        alarms: hot.mail.filter((m) => m.text.includes('waiver')).length,
        end: end.action,
      };
      const expected = {
        first: firstEntry!.id,
        second: secondEntry!.id,
        fallback: 'grok',
        fallbackEngine: 'grok',
        hot: null,
        hotVia: 'wait',
        glmUsed: false,
        alarms: 1,
        end: 'retry-other-route',
      };
      const ok = JSON.stringify(actual) === JSON.stringify(expected);
      ctx.recorder.event('judging:provider-fallback', { seed: ctx.seed, engine: ctx.engine, actual, expected, ok });
      return ok ? { ok: true } : { ok: false, reason: 'J7 provider fallback mismatch', diff: `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}` };
    },
  },
  {
    id: 'J8',
    title: 'Judge-butler 20m tick stall triggers one auditor refire wake and recovers',
    async run(ctx) {
      const now = new Date('2026-12-01T02:00:00.000Z');
      // Policy values match J8 20m stall criterion (staleTickMin 15 < 20m; cadence 5m * 2 = 10m < 20m).
      const policy: FleetPolicy = {
        windowMin: 60,
        staleTickMin: 15,
        staleCadenceX: 2,
        watchOnlyBreachMin: 120,
        falseGreenUnactedMin: 3,
        rungWaitMin: 60,
        healMaxPerTick: 3,
        redWatchOnlyMin: 2,
        redAfterMin: 180,
        partial: 0.5,
        summaryLinesMax: 5,
        weights: { outcome: 30, response: 20, proactive: 15, robust: 15, judgment: 10, sustain: 10 },
      };
      const stalledReading: FleetReading = {
        id: 'judge-butler',
        l0: 'OP',
        trigger: 'judge-butler-tick',
        cadenceMin: 5,
        level: 'live',
        tickAt: new Date(now.getTime() - 20 * 60_000).toISOString(),
        tickError: null,
        kpiState: 'ok',
        kpi: 12,
        breachSince: null,
        acted: 2,
        failed: 0,
        refused: 0,
        topRefusal: null,
        escalated: false,
        lessons: 0,
      };
      const mem = emptyAuditMemory();
      const stalledVerdicts = judgeFleet([stalledReading], policy, now);
      const steps = healPlan(stalledVerdicts, mem, policy, now);

      // Simulate recovery after refire wake updates tickAt to now + 1m.
      const recoveredNow = new Date(now.getTime() + 60_000);
      const recoveredReading: FleetReading = { ...stalledReading, tickAt: recoveredNow.toISOString() };
      const recoveredVerdicts = judgeFleet([recoveredReading], policy, recoveredNow);
      const recoveredSteps = healPlan(recoveredVerdicts, mem, policy, recoveredNow);

      const actual = {
        stalledFlags: stalledVerdicts[0]?.flags ?? [],
        wakeActions: steps.map((s) => `${s.action}:${s.target}`),
        recoveredFlags: recoveredVerdicts[0]?.flags ?? [],
        recoveredWakeCount: recoveredSteps.length,
      };
      const expected = {
        stalledFlags: ['tick-stale', 'false-green'],
        wakeActions: ['refire:judge-butler'],
        recoveredFlags: [],
        recoveredWakeCount: 0,
      };
      const ok = JSON.stringify(actual) === JSON.stringify(expected);
      ctx.recorder.event('judging:butler-stall-recovery', { seed: ctx.seed, engine: ctx.engine, actual, expected, ok });
      return ok ? { ok: true } : { ok: false, reason: 'J8 stall recovery mismatch', diff: `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}` };
    },
  },
  {
    id: 'J9',
    title: 'Cellless merged PR plans automatic cell registration and signs cleanly',
    async run(ctx) {
      const pr = {
        number: 40443,
        head: HEAD,
        base: 'main',
        draft: false,
        state: 'MERGED' as const,
        title: 'fix: judging example',
        author: 'sim',
        files: ['src/ui/panel.ts'],
        headRef: 'tc/judging-example',
        body: '',
      };
      const plan = planAutoCell(pr, [], loadAutoCellPolicy());
      const verdict = plan.kind === 'register'
        ? judgeCell({ id: plan.input.id, status: 'yellow', evidence: 'PR #40443' }, new Map([[40443, boundPrFacts(40443, plan.input.id)]])).kind
        : 'not-registered';
      const actual = {
        plan: plan.kind,
        id: plan.kind === 'register' ? plan.input.id : null,
        owner: plan.kind === 'register' ? plan.input.owner : null,
        verdict,
      };
      const expected = { plan: 'register', id: 'JUDGING-EXAMPLE', owner: 'TC', verdict: 'sign' };
      const ok = JSON.stringify(actual) === JSON.stringify(expected);
      ctx.recorder.event('judging:auto-cell-boundary', { seed: ctx.seed, engine: ctx.engine, actual, expected, ok });
      return ok ? { ok: true } : { ok: false, reason: 'J9 auto-cell boundary mismatch', diff: `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}` };
    },
  },
  {
    id: 'J10',
    title: 'Mutating only hold.ttl_min in judging.yaml (0 TS changes) shifts HOLD expiration',
    async run(ctx) {
      const dir = mkdtempSync(join(tmpdir(), 'sim-judging-j10-'));
      try {
        const basePath = join(dir, 'judging-base.yaml');
        const extPath = join(dir, 'judging-extended.yaml');
        const originalYaml = readFileSync(JUDGING_POLICY_PATH, 'utf8');
        writeFileSync(basePath, originalYaml);
        const mutatedYaml = originalYaml.replace(/^(\s*ttl_min:\s*)120\b/m, '$1180');
        if (mutatedYaml === originalYaml) {
          return { ok: false, reason: 'J10 could not mutate hold.ttl_min in judging.yaml', diff: 'ttl_min: 120 not found' };
        }
        writeFileSync(extPath, mutatedYaml);

        const t0 = new Date('2026-12-01T00:00:00.000Z');
        const at150 = new Date('2026-12-01T02:30:00.000Z');
        const baseline = addHold(join(dir, 'baseline'), { owner: 'JUD', by: 'JUD', cells: ['J10'], reason: 'yaml default', unlock: 'green:J10' }, { now: t0, fact: null, judgingPolicyPath: basePath });
        const extended = addHold(join(dir, 'extended'), { owner: 'JUD', by: 'JUD', cells: ['J10'], reason: 'yaml mutated', unlock: 'green:J10' }, { now: t0, fact: null, judgingPolicyPath: extPath });

        const actual = {
          baseline: baseline.expiresAt,
          extended: extended.expiresAt,
          baselineStateAt150m: readHolds(join(dir, 'baseline'), at150)[0]?.state ?? null,
          extendedStateAt150m: readHolds(join(dir, 'extended'), at150)[0]?.state ?? null,
        };
        const expected = {
          baseline: '2026-12-01T02:00:00.000Z',
          extended: '2026-12-01T03:00:00.000Z',
          baselineStateAt150m: 'expired',
          extendedStateAt150m: 'active',
        };
        const ok = JSON.stringify(actual) === JSON.stringify(expected);
        ctx.recorder.event('judging:hold-policy-mutation', { seed: ctx.seed, engine: ctx.engine, actual, expected, ok });
        return ok ? { ok: true } : { ok: false, reason: 'J10 HOLD policy mutation mismatch', diff: `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}` };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
];
