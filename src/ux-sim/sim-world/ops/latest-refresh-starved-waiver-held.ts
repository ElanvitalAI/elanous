import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLandTickSnapshot, resolveLandPrNow } from '../../../cli/land-graph-cli.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { liveGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { refreshLocalGitLatest, type LocalGitRunner } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { parseReviewHoldPolicy } from '../../../land-graph/review-hold.js';
import { parseReviewWaiverPolicy, type ReviewWaiverPorts } from '../../../land-graph/review-waiver.js';
import { runReviewWaiverTick, type ReviewWaiverTickRow } from '../../../land-graph/review-waiver-tick.js';
import { admitLaneLaunch, classifyReserve, loadRunTimeoutPolicy, startRateGate } from '../../../loops/trigger-launch.js';
import { HOLD_TEXT, policyText } from '../judge/review-waiver-collect-prefilter.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LATEST-REFRESH-STARVED-WAIVER-HELD',
  title: 'Latest refresh keeps priority heads current under ordinary quota saturation',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const repo = { root: stateRoot, slug: 'sim/refresh' };
    const ids = [41, 42, 43, 44, 45, 46];
    const prs = ids.map(number => ({ number, headRefOid: 'a'.repeat(40), state: 'OPEN', title: 'sim', baseRefName: 'main', isDraft: false, files: [] }));
    const policy = liveGhGovernorPolicy()!;
    const start = Date.parse('2026-12-11T01:00:00Z');
    let time = start - 900_000;
    const now = () => time;
    let remote = 'a'.repeat(40);
    let local = '';
    let fetches = 0;
    const git: LocalGitRunner = (_, args) => {
      let stdout = '';
      if (args[0] === 'fetch') {
        deepStrictEqual(args.filter(arg => arg.startsWith("+refs/pull/")), ids.map(n => `+refs/pull/${n}/head:refs/remotes/origin/pr/${n}`));
        fetches++;
        local = remote;
      } else if (args[0] === 'for-each-ref') stdout = ids.map(n => `${local} refs/remotes/origin/pr/${n}`).join('\n');
      else if (args[0] === 'rev-parse') stdout = args[2]?.includes('/pr/') ? local : 'f'.repeat(40);
      else if (args[0] === 'diff') stdout = 'sim.ts';
      return { status: ['merge-base', 'cat-file'].includes(args[0]!) ? 1 : 0, stdout, stderr: '' };
    };
    const refresh = () => refreshLocalGitLatest({ slug: repo.slug, cwd: stateRoot },
      { stateRoot, repo: stateRoot, now, policy, git, prNumbers: ids, allOpen: true });
    equal(refresh().ok, true);
    const text = policyText('2027-01-01T00:00:00Z') +
      '\npriority: { lane_tags: [p0], over_strict: false, comment_reads_per_run: 20, max_per_run: 6 }';
    const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: text });
    const measured: string[] = [];
    const ports: ReviewWaiverPorts = {
      stateRoot, now: () => new Date(time),
      listPrs: async () => readLandTickSnapshot(stateRoot, {}, repo, { now, git, readPrs: () => prs }).prs,
      laneLines: () => ids.map(n => `${n}|p0 sim`), hasFail: () => true,
      prNow: async n => resolveLandPrNow(n, { repo, stateRoot, now, git, snapshot: { fetchedAt: time, prs } }),
      admissionKey: p => p.head,
      admission: p => { measured.push(p.head); return { admit: false, cls: 'review-fail', why: 'sim FAIL' }; },
      ledger: new DecisionLedger({ stateDir: join(stateRoot, 'decisions'), now: () => new Date(time) }),
      pregate: () => null, review: () => null, securityPathContact: () => false, comments: async () => [],
      comment: async () => false, prState: async () => 'OPEN', prUrl: () => null, diffStats: () => null,
      cardMessage: () => null, cardStatus: () => {}, crownIds: () => ['1'], digest: async () => true,
      sendBack: async () => ({ mailed: true, commented: true }), reviewHoldPolicy: () => hold, callLLM: null,
    };
    // A missed refresh leaves the tick to recover on its own. Include a gap beyond today's 1200 s stale limit.
    for (const [minute, tip] of [[0, 'b'], [14, 'c'], [36, 'd']] as const) {
      time = start + minute * 60_000;
      remote = tip.repeat(40);
      measured.length = 0;
      const before = fetches;
      const { result } = await runReviewWaiverTick(ports, { policy: parseReviewWaiverPolicy(text), root: join(stateRoot, 'graph') });
      equal(result.status, 'done');
      equal(fetches - before, 1);
      deepStrictEqual(measured, Array(6).fill(tip.repeat(40)));
    }
    const rows = readFileSync(join(stateRoot, 'land-graph/review-waiver-ticks.jsonl'), 'utf8').trim().split('\n')
      .map(line => (JSON.parse(line) as ReviewWaiverTickRow).timing?.priority);
    deepStrictEqual(rows.map(p => [p?.held, p?.measured]), [[0, 6], [0, 6], [0, 6]]);

    const graphId = 'latest-refresh';
    const limits = classifyReserve(loadRunTimeoutPolicy(), [{ graphId, goalDeadlineMin: 65 }]);
    const full = Array.from({ length: 8 }, (_, i) => ({ graphId: `ordinary-${i}`, live: true }));
    let runs = 0;
    for (let minute = 0; minute < 60; minute += 3) {
      time = start + (60 + minute) * 60_000;
      const gate = startRateGate(limits.startRate!, { load1: null, ncpu: 8 }, () => 6);
      if (gate.admit(limits.reserve!.graphs.includes(graphId)) || !admitLaneLaunch(limits, graphId, 'think', full, 1).ok) continue;
      const r = refresh();
      if (r.ok && !r.skipped && r.state.lastOkAt === time) runs++;
    }
    ctx.recorder.event('latest-refresh', { runs, windows: 20, priority: rows });
    ok(runs >= 16, `${runs}/20 refresh windows completed`);
    return { ok: true };
  },
}];
