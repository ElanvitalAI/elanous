import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { lightRepairs, ruleRewritten } from '../../../kit/fleet-conductor/light-repair.js';
import type { Proposal } from '../../../kit/fleet-conductor/foreign-pr.js';
import { git, world } from '../fleet/repair-goals-go-to-subagents.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-EA86B739-5347-1-REST-W2-REST-REMAINING',
  title: 'Release branches refuse light repair',
  async run(ctx) {
    const previous = getTestStateRoot();
    setTestStateRoot(join(ctx.universeRoot, 'state-root'));
    try {
      const w = await world(join(ctx.universeRoot, 'release'), { 42: { branch: 'release/0.4.31' } });
      const ports = w.deps().ports;
      ports.githubLogin = () => true;
      ports.headTimes = heads => new Map(heads.map(head => [head, Date.parse('2026-12-20T00:00:00Z')]));
      ports.branchWork = () => null;
      const before = w.tip('release/0.4.31'), headsBefore = w.heads().sort();
      for (let i = 0; i < 3; i++) w.placed();
      const row = w.row();
      const got = { reason: row.notLight, why: row.why, launches: w.launches.length, unchanged: w.tip('release/0.4.31') === before, heads: w.heads() };
      ctx.recorder.event('release-repair', got);
      if (got.why !== 'FLEET-NO-PUSH-FOREIGN-PR: release branch is protected from repair' || /github login/i.test(got.why ?? '') || got.launches !== 0 || !got.unchanged || JSON.stringify(got.heads.sort()) !== JSON.stringify(headsBefore)) return simWorldFailure('release branch refusal, placement or push differs', JSON.stringify(got));
      const other = await world(join(ctx.universeRoot, 'other'), { 43: { branch: 'fleet/ordinary' } });
      if (other.placed().length !== 1) return simWorldFailure('ordinary fleet repair no longer places');
      return { ok: true };
    } finally { setTestStateRoot(previous ?? null); }
  },
}, {
  id: 'CASE-REPAIR-EA86B739-5347-1-REST-W2-REST-REMAINING', title: 'A release branch holds repair without login advice',
  async run(ctx) {
    const previous = getTestStateRoot(), previousTrace = process.env.GIT_TRACE;
    setTestStateRoot(join(ctx.universeRoot, 'test-state'));
    try {
      // The delivered W2 guarded a newly changed review-hold policy, not merely release branches.
      const reviewHold = ruleRewritten(args => {
        if (args[0] === 'merge-base') return { status: 0, stdout: 'base\n' };
        const paths = args.slice(args.indexOf('--') + 1);
        return { status: 0, stdout: args[5] === 'old-head' || !paths.includes('graphs/policies/land-review-hold.yaml') ? '' : 'graphs/policies/land-review-hold.yaml\0' };
      }, 'main', 'old-head', 'new-head');
      const w = await world(join(ctx.universeRoot, 'release'), { 42: { branch: 'release/0.4.31' } });
      const d = w.deps(), ports = d.ports, before = w.tip('release/0.4.31');
      ports.hqLaneText = () => '';
      ports.githubLogin = () => true;
      ports.headTimes = heads => new Map(heads.map(h => [h, Date.parse('2026-12-20T00:00:00Z')]));
      ports.branchWork = () => null;
      const trace = join(ctx.universeRoot, 'release-git-trace'), controlTrace = join(ctx.universeRoot, 'control-git-trace');
      const isPush = (line: string) => /trace: (?:built-in: )?git (?:[^\n]* )?push(?:\s|$)/.test(line);
      process.env.GIT_TRACE = controlTrace;
      git(w.at('hq'), ['push', '--dry-run', 'origin', 'main']);
      if (!existsSync(controlTrace) || !readFileSync(controlTrace, 'utf8').split('\n').some(isPush)) return simWorldFailure('git trace must detect a synthetic push attempt');
      process.env.GIT_TRACE = trace;
      let seeds = 0, ships = 0;
      const seedRepair = ports.seedRepair!, shipToHq = ports.shipToHq!;
      ports.seedRepair = (...args) => { seeds++; return seedRepair(...args); };
      ports.shipToHq = (...args) => { ships++; return shipToHq(...args); };
      const goal = w.row(), notes: Record<string, unknown>[] = [];
      const target = { pr: 42, branch: 'release/0.4.31', head: before, proposal: 'fleet/proposal-42-test' };
      const gate = { target: () => target, rightOf: () => ({ right: 'proposal' as const, why: 'seat branch', owner: 'seat', branch: target.branch, head: target.head, proposal: target.proposal } satisfies Proposal), named: () => ({ title: 'fleet: a part', labels: [] }) };
      const fit = lightRepairs(d, { goals: {}, batches: {}, pregates: {} } as any, [goal], gate, 1, n => notes.push(n));
      const placed = w.placed(), again = w.placed(), row = w.row();
      const after = w.tip('release/0.4.31');
      const traceText = existsSync(trace) ? readFileSync(trace, 'utf8') : '';
      const pushAttempts = traceText.split('\n').filter(isPush);
      const repairEvents = w.log().split('\n').filter(line => line.includes('repair-stays-heavy') || line.includes('repair-refused'));
      const got = { fit: fit.size, reason: goal.notLight, notes, placed: placed.length, again: again.length, seeds, ships, pushAttempts, tracePresent: Boolean(traceText), repairEvents, unchanged: before === after, row };
      ctx.recorder.event('release-branch-repair', got);
      if (fit.size !== 0 || goal.notLight !== 'release branch is held from repair' || row.wait?.code !== 'repair-refused' || row.wait?.why !== 'release branch is held from repair' || /github.{0,20}login|login.{0,20}github/i.test(JSON.stringify({ notes, row, repairEvents })) || placed.length !== 0 || again.length !== 0 || seeds !== 0 || ships !== 0 || !traceText || pushAttempts.length !== 0 || before !== after)
        return simWorldFailure('release branch must refuse without login advice, push or placement', JSON.stringify(got));
      const cross = await world(join(ctx.universeRoot, 'cross-release'), { 44: { branch: 'Release/0.4.31' } });
      const cd = cross.deps(), view = cd.ports.prView!;
      cd.ports.prView = n => ({ ...view(n)!, isCrossRepository: true });
      const crossBefore = cross.tip('Release/0.4.31'), crossFirst = cross.placed(), crossAgain = cross.placed(), crossRow = cross.row();
      if (reviewHold !== 'the repair touched: a rule of landing that this pull request was not about: graphs/policies/land-review-hold.yaml' || crossRow.notLight !== 'release branch is held from repair' || crossFirst.length !== 0 || crossAgain.length !== 0 || cross.tip('Release/0.4.31') !== crossBefore) return simWorldFailure('W2 review-hold protection and uppercase cross-repository release hold remain', JSON.stringify({ reviewHold, crossRow, crossFirst, crossAgain }));
      const lane = await world(join(ctx.universeRoot, 'lane'), { 43: { branch: 'seat/feature' } });
      const ld = lane.deps(); ld.ports.hqLaneText = () => '43|queued';
      const lg = lane.row(), lt = { pr: 43, branch: 'seat/feature', head: lane.tip('seat/feature'), proposal: 'fleet/proposal-43-test' };
      const lf = lightRepairs(ld, { goals: {}, batches: {}, pregates: {} } as any, [lg], { target: () => lt, rightOf: () => ({ right: 'proposal' as const, why: 'seat branch', owner: 'seat', branch: lt.branch, head: lt.head, proposal: lt.proposal } satisfies Proposal), named: () => ({ title: 'fleet: a part', labels: [] }) }, 1, () => {});
      if (lf.size !== 0 || lg.notLight !== 'PR already present on the landing lane') return simWorldFailure('existing lane hold must remain', JSON.stringify({ size: lf.size, reason: lg.notLight }));
      const laneGate = { target: () => lt, rightOf: () => ({ right: 'proposal' as const, why: 'seat branch', owner: 'seat', branch: lt.branch, head: lt.head, proposal: lt.proposal } satisfies Proposal), named: () => ({ title: 'fleet: a part', labels: [] }) };
      ld.ports.hqLaneText = () => undefined as never;
      const unread = lane.row();
      const unreadFit = lightRepairs(ld, { goals: {}, batches: {}, pregates: {} } as any, [unread], laneGate, 1, () => {});
      if (unreadFit.size !== 0 || unread.notLight !== 'another seat owns the branch') return simWorldFailure('unread lane must still hold', JSON.stringify({ size: unreadFit.size, reason: unread.notLight }));
      ld.ports.hqLaneText = () => '';
      ld.ports.headTimes = heads => new Map(heads.map(h => [h, Date.parse('2026-12-20T00:00:00Z')]));
      ld.ports.branchWork = () => 'at work';
      const active = lane.row();
      const activeFit = lightRepairs(ld, { goals: {}, batches: {}, pregates: {} } as any, [active], laneGate, 1, () => {});
      if (activeFit.size !== 0 || active.notLight !== 'the owner may still be working on the branch') return simWorldFailure('active owner must still hold', JSON.stringify({ size: activeFit.size, reason: active.notLight }));
      return { ok: true };
    } finally {
      if (previousTrace === undefined) delete process.env.GIT_TRACE; else process.env.GIT_TRACE = previousTrace;
      setTestStateRoot(previous ?? null);
    }
  },
}];
