// A synthetic GitHub list enters the shipped snapshot reader, land inventory, tick and desk dispatch.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { readLandTickSnapshot } from '../../../cli/land-graph-cli.js';
import { dispatchOnce, fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { liveDeskPrHeads } from '../../../kit/gate-desk/live.js';
import { liveGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { invalidateOpenPrSnapshot, readOpenPrSnapshot, type SnapshotRun } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { tickLand, type LandDeps } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-BIRTH-PREGATE-REST-PR-DOOR', title: 'Manual PR openings enter receipt supply',
  async run(ctx) {
    const root = ctx.universeRoot, target = { slug: 'sim/pr-door', root: null };
    let time = Date.parse('2026-12-23T00:00:00Z');
    mkdirSync(root, { recursive: true });
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const policy = liveGhGovernorPolicy();
    if (!policy) return simWorldFailure('C1 synthetic input for PR-DOOR at real entry point: expected readable GitHub governor policy, observed unavailable');
    const kinds = parseJobKinds(readFileSync(new URL('../../../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8'));
    const store = fileDeskStore(join(root, 'desk'), () => time);
    const rehome = rehomeDesk(store, kinds, 16, () => ({ stranded: false, why: 'no receipt' }), () => time);
    const head = 'a'.repeat(40), moved = 'b'.repeat(40);
    const external = Array.from({ length: 6 }, (_, i) => ({ number: 80001 + i, headRefOid: head, headRefName: `manual-${i}`, baseRefName: 'main', isDraft: i === 5, state: 'OPEN', title: 'manual', author: { login: 'human' }, body: '', labels: [] }));
    const github = (args: string[]): SnapshotRun => {
      if (args[0] === 'pr' && args[1] === 'list') return { ok: true, exitCode: 0, stdout: JSON.stringify(external), stderr: '' };
      const query = args.find(a => a.startsWith('query=')) ?? '';
      const repo: Record<string, unknown> = {};
      for (const match of query.matchAll(/p(\d+): pullRequest\(number: (\d+)\)/g)) {
        const pr = external.find(p => p.number === Number(match[2]));
        if (pr) repo[`p${pr.number}`] = { headRefOid: pr.headRefOid, files: { nodes: [{ path: 'src/x.ts' }], pageInfo: { hasNextPage: false } } };
      }
      return { ok: true, exitCode: 0, stdout: JSON.stringify({ data: { repository: repo } }), stderr: '' };
    };
    const refresh = () => readOpenPrSnapshot(target, { stateRoot: root, now: () => time, policy, run: github, sleep: () => {} });
    const inventory = () => readLandTickSnapshot(root, {} as never, target, { cachedOnly: true, now: () => time }).prs;
    const deps: LandDeps = {
      now: () => new Date(time), stateRoot: root, mode: 'live', slots: 0, org: { path: org },
      listPrs: async () => inventory(), prNow: async n => inventory().find(p => p.number === n) ?? null,
      receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, rehome,
    };
    refresh();
    await tickLand(deps);
    await tickLand(deps);
    const rows = () => store.list().map(j => [j.kind, j.params.pr, j.params.head, j.status]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const failures: string[] = [];
    const check = (ok: boolean, row: string, part: string, expected: unknown, observed: unknown) => {
      if (!ok) failures.push(`${row} ${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const first = rows();
    const expected = ['80001', '80002', '80003', '80004', '80005'].map(pr => ['pregate-light', pr, head, 'queued']);
    check(JSON.stringify(first.filter(r => r[1] !== '80006')) === JSON.stringify(expected), 'C1', 'five non-draft manual PR openings', expected, first.filter(r => r[1] !== '80006'));
    check(!first.some(r => r[1] === '80006'), 'C1', 'drafts', [], first.filter(r => r[1] === '80006'));
    check(JSON.stringify(first) === JSON.stringify(expected), 'U1', 'synthetic input for PR-DOOR at real entry point', expected, first);
    time += 60_000;
    external[0] = { ...external[0]!, headRefOid: moved };
    invalidateOpenPrSnapshot(root, target);
    refresh();
    await tickLand(deps);
    const afterMove = rows();
    const movedJob = ['pregate-light', '80001', moved, 'queued'];
    const moveOk = afterMove.length === 6 && afterMove.some(r => JSON.stringify(r) === JSON.stringify(movedJob));
    check(moveOk, 'C1', 'head moves', { count: 6, movedJob }, { count: afterMove.length, jobs: afterMove });
    check(moveOk, 'U1', 'synthetic input for PR-DOOR at real entry point', { count: 6, movedJob }, { count: afterMove.length, jobs: afterMove });
    time += 1_000;
    dispatchOnce(store, kinds, { nowMs: time, runnerHost: hostname(), alive: () => true, kill: () => { throw Error('no running job expected'); }, launch: () => { throw Error('no room'); }, room: () => [], prHeads: () => liveDeskPrHeads(root, time, target) });
    const final = rows();
    const wanted = [['pregate-light', '80001', head, 'cancelled'], ['pregate-light', '80001', moved, 'queued'], ...['80002', '80003', '80004', '80005'].map(pr => ['pregate-light', pr, head, 'queued'])];
    check(JSON.stringify(final) === JSON.stringify(wanted), 'C1', 'head moves', wanted, final);
    check(JSON.stringify(final) === JSON.stringify(wanted), 'U1', 'synthetic input for PR-DOOR at real entry point', wanted, final);
    await tickLand(deps);
    const repeated = rows();
    check(JSON.stringify(repeated) === JSON.stringify(wanted), 'C1', 'head moves', wanted, repeated);
    check(JSON.stringify(repeated) === JSON.stringify(wanted), 'U1', 'synthetic input for PR-DOOR at real entry point', wanted, repeated);
    time += 60_000;
    external[5] = { ...external[5]!, isDraft: false };
    invalidateOpenPrSnapshot(root, target);
    refresh();
    await tickLand(deps);
    const ready = rows();
    const readyExpected = [...wanted, ['pregate-light', '80006', head, 'queued']];
    check(JSON.stringify(ready) === JSON.stringify(readyExpected), 'C1', 'drafts', readyExpected, ready);
    check(JSON.stringify(ready) === JSON.stringify(readyExpected), 'U1', 'synthetic input for PR-DOOR at real entry point', readyExpected, ready);
    ctx.recorder.event('pr-door', { first, afterMove, final, ready });
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
