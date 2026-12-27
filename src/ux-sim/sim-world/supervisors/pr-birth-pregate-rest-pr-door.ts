// A synthetic GitHub list enters the shipped snapshot reader, land inventory, tick and desk dispatch.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { makePrManager, type CmdRunner } from '../../../autopilot/pr-manager.js';
import { readLandTickSnapshot } from '../../../cli/land-graph-cli.js';
import { dispatchOnce, fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { liveDeskPrHeads } from '../../../kit/gate-desk/live.js';
import { liveGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { invalidateOpenPrSnapshot, readOpenPrSnapshot, type SnapshotRun } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { tickLand, type LandDeps } from '../../../land-graph/land-graph.js';
import { loadPregateBirthPolicy, pregateHandTurnEnd, submitPregateBirth } from '../../../worker/capsule-pregate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-BIRTH-PREGATE-REST-PR-DOOR', title: 'Manual PR openings enter receipt supply',
  async run(ctx) {
    const root = ctx.universeRoot, target = { slug: 'sim/pr-door', root: null };
    const prDoorRoot = join(root, 'pr-door');
    let time = Date.parse('2026-12-23T00:00:00Z');
    mkdirSync(prDoorRoot, { recursive: true });
    const org = join(prDoorRoot, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const policy = liveGhGovernorPolicy();
    if (!policy) return simWorldFailure('C1 synthetic input for PR-DOOR at real entry point: expected readable GitHub governor policy, observed unavailable');
    const kinds = parseJobKinds(readFileSync(new URL('../../../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8'));
    const failures: string[] = [];
    const check = (ok: boolean, row: string, part: string, expected: unknown, observed: unknown) => {
      if (!ok) failures.push(`${row} ${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const head = 'a'.repeat(40), moved = 'b'.repeat(40);
    try {
      const store = fileDeskStore(join(prDoorRoot, 'desk'), () => time);
      const rehome = rehomeDesk(store, kinds, 16, () => ({ stranded: false, why: 'no receipt' }), () => time);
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
      const refresh = () => readOpenPrSnapshot(target, { stateRoot: prDoorRoot, now: () => time, policy, run: github, sleep: () => {} });
      const inventory = () => readLandTickSnapshot(prDoorRoot, {} as never, target, { cachedOnly: true, now: () => time }).prs;
      const deps: LandDeps = {
        now: () => new Date(time), stateRoot: prDoorRoot, mode: 'live', slots: 0, org: { path: org },
        listPrs: async () => inventory(), prNow: async n => inventory().find(p => p.number === n) ?? null,
        receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
        land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, rehome,
      };
      refresh();
      await tickLand(deps);
      await tickLand(deps);
      const rows = () => store.list().map(j => [j.kind, j.params.pr, j.params.head, j.status]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      const first = rows();
      const expected = ['80001', '80002', '80003', '80004', '80005'].map(pr => ['pregate-light', pr, head, 'queued']);
      check(JSON.stringify(first.filter(r => r[1] !== '80006')) === JSON.stringify(expected), 'C1', 'five non-draft manual PR openings', expected, first.filter(r => r[1] !== '80006'));
      check(!first.some(r => r[1] === '80006'), 'C1', 'drafts', [], first.filter(r => r[1] === '80006'));
      check(JSON.stringify(first) === JSON.stringify(expected), 'U1', 'synthetic input for PR-DOOR at real entry point', expected, first);
      time += 60_000;
      external[0] = { ...external[0]!, headRefOid: moved };
      invalidateOpenPrSnapshot(prDoorRoot, target);
      refresh();
      await tickLand(deps);
      const afterMove = rows();
      const movedJob = ['pregate-light', '80001', moved, 'queued'];
      const moveOk = afterMove.length === 6 && afterMove.some(r => JSON.stringify(r) === JSON.stringify(movedJob));
      check(moveOk, 'C1', 'head moves', { count: 6, movedJob }, { count: afterMove.length, jobs: afterMove });
      check(moveOk, 'U1', 'synthetic input for PR-DOOR at real entry point', { count: 6, movedJob }, { count: afterMove.length, jobs: afterMove });
      time += 1_000;
      dispatchOnce(store, kinds, { nowMs: time, runnerHost: hostname(), alive: () => true, kill: () => { throw Error('no running job expected'); }, launch: () => { throw Error('no room'); }, room: () => [], prHeads: () => liveDeskPrHeads(prDoorRoot, time, target) });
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
      invalidateOpenPrSnapshot(prDoorRoot, target);
      refresh();
      await tickLand(deps);
      const ready = rows();
      const readyExpected = [...wanted, ['pregate-light', '80006', head, 'queued']];
      check(JSON.stringify(ready) === JSON.stringify(readyExpected), 'C1', 'drafts', readyExpected, ready);
      check(JSON.stringify(ready) === JSON.stringify(readyExpected), 'U1', 'synthetic input for PR-DOOR at real entry point', readyExpected, ready);
      ctx.recorder.event('pr-door', { first, afterMove, final, ready });
    } finally {
      rmSync(prDoorRoot, { recursive: true, force: true });
    }
    // A job can be asked after the list question but before that older list is written.
    const intervalRoot = join(root, 'pr-door-interval');
    const intervalTarget = { slug: 'sim/pr-door-interval', root: null };
    let intervalTime = Date.parse('2026-12-23T01:00:00Z');
    const intervalOldHead = 'c'.repeat(40), intervalNewHead = 'd'.repeat(40);
    let intervalHead = intervalOldHead;
    let moveDuringList = false;
    try {
      mkdirSync(intervalRoot, { recursive: true });
      const intervalOrg = join(intervalRoot, 'federation.yaml');
      writeFileSync(intervalOrg, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
      const intervalStore = fileDeskStore(join(intervalRoot, 'desk'), () => intervalTime);
      const intervalRehome = rehomeDesk(intervalStore, kinds, 16, () => ({ stranded: false, why: 'no receipt' }), () => intervalTime);
      const intervalGithub = (args: string[]): SnapshotRun => {
        if (args[0] === 'pr' && args[1] === 'list') {
          const stdout = JSON.stringify([{ number: 81001, headRefOid: intervalHead, headRefName: 'interval', baseRefName: 'main', isDraft: false, state: 'OPEN', title: 'interval', author: { login: 'human' }, body: '', labels: [], files: [{ path: 'src/x.ts' }] }]);
          if (moveDuringList) {
            intervalTime += 30_000;
            intervalHead = intervalNewHead;
            intervalRehome.submit(81001, intervalHead, 'new head during snapshot refresh', { supply: true });
            intervalTime += 30_000;
          }
          return { ok: true, exitCode: 0, stdout, stderr: '' };
        }
        throw Error(`unexpected synthetic GitHub call: ${args.join(' ')}`);
      };
      const intervalRefresh = () => readOpenPrSnapshot(intervalTarget, { stateRoot: intervalRoot, now: () => intervalTime, policy, run: intervalGithub, sleep: () => {} });
      const intervalInventory = () => readLandTickSnapshot(intervalRoot, {} as never, intervalTarget, { cachedOnly: true, now: () => intervalTime }).prs;
      const intervalDeps: LandDeps = {
        now: () => new Date(intervalTime), stateRoot: intervalRoot, mode: 'live', slots: 0, org: { path: intervalOrg },
        listPrs: async () => intervalInventory(), prNow: async n => intervalInventory().find(p => p.number === n) ?? null,
        receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
        land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, rehome: intervalRehome,
      };
      const intervalRows = () => intervalStore.list().map(j => [j.kind, j.params.pr, j.params.head, j.status]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      intervalRefresh();
      await tickLand(intervalDeps);
      await tickLand(intervalDeps);
      const intervalBefore = intervalRows();
      const intervalBeforeWanted = [['pregate-light', '81001', 'cccccccccccccccccccccccccccccccccccccccc', 'queued']];
      check(JSON.stringify(intervalBefore) === JSON.stringify(intervalBeforeWanted), 'C1', 'interval seed job', intervalBeforeWanted, intervalBefore);
      check(JSON.stringify(intervalBefore) === JSON.stringify(intervalBeforeWanted), 'U1', 'interval seed through PR-DOOR', intervalBeforeWanted, intervalBefore);
      intervalTime += 60_000;
      moveDuringList = true;
      invalidateOpenPrSnapshot(intervalRoot, intervalTarget);
      intervalRefresh();
      moveDuringList = false;
      const intervalFacts = liveDeskPrHeads(intervalRoot, intervalTime, intervalTarget);
      check(intervalTime === Date.parse('2026-12-23T01:02:00Z'), 'C1', 'refresh finishes after the head move', '2026-12-23T01:02:00.000Z', new Date(intervalTime).toISOString());
      check(intervalFacts?.fetchedAtMs === Date.parse('2026-12-23T01:01:00Z'), 'C1', 'desk facts retain the list question time', '2026-12-23T01:01:00.000Z', intervalFacts ? new Date(intervalFacts.fetchedAtMs).toISOString() : null);
      check(intervalFacts?.heads.get(81001) === 'cccccccccccccccccccccccccccccccccccccccc', 'U1', 'older list remains the desk input', 'cccccccccccccccccccccccccccccccccccccccc', intervalFacts?.heads.get(81001) ?? null);
      dispatchOnce(intervalStore, kinds, {
        nowMs: intervalTime, runnerHost: hostname(), alive: () => true,
        kill: () => { throw Error('no running job expected'); }, launch: () => { throw Error('no room'); },
        room: () => [], prHeads: () => liveDeskPrHeads(intervalRoot, intervalTime, intervalTarget),
      });
      const intervalWanted = [
        ['pregate-light', '81001', 'cccccccccccccccccccccccccccccccccccccccc', 'cancelled'],
        ['pregate-light', '81001', 'dddddddddddddddddddddddddddddddddddddddd', 'queued'],
      ];
      const intervalMoved = intervalRows();
      check(JSON.stringify(intervalMoved) === JSON.stringify(intervalWanted), 'C1', 'head move cancels the old job and queues the new job', intervalWanted, intervalMoved);
      dispatchOnce(intervalStore, kinds, {
        nowMs: intervalTime, runnerHost: hostname(), alive: () => true,
        kill: () => { throw Error('no running job expected'); }, launch: () => { throw Error('no room'); },
        room: () => [], prHeads: () => intervalFacts,
      });
      const intervalAfterDispatch = intervalRows();
      check(JSON.stringify(intervalAfterDispatch) === JSON.stringify(intervalWanted), 'C1', 'older list cannot cancel the new-head job', intervalWanted, intervalAfterDispatch);
      check(JSON.stringify(intervalAfterDispatch) === JSON.stringify(intervalWanted), 'U1', 'interval head move through shipped desk entry', intervalWanted, intervalAfterDispatch);
      intervalTime += 1_000;
      invalidateOpenPrSnapshot(intervalRoot, intervalTarget);
      intervalRefresh();
      await tickLand(intervalDeps);
      await tickLand(intervalDeps);
      const intervalRepeated = intervalRows();
      check(JSON.stringify(intervalRepeated) === JSON.stringify(intervalWanted), 'C1', 'new head remains deduplicated after refresh', intervalWanted, intervalRepeated);
      check(JSON.stringify(intervalRepeated) === JSON.stringify(intervalWanted), 'U1', 'new head through refreshed PR-DOOR', intervalWanted, intervalRepeated);
      ctx.recorder.event('pr-door-interval', { intervalBefore, intervalMoved, intervalAfterDispatch, intervalRepeated });
    } finally {
      rmSync(intervalRoot, { recursive: true, force: true });
    }

    // E1: the piece of PR-BIRTH-PREGATE already delivered stays unchanged and pinned.
    const birthRoot = join(root, 'pr-birth-pregate-e1');
    try {
      mkdirSync(birthRoot, { recursive: true });
      const birthStore = fileDeskStore(join(birthRoot, 'desk'));
      const birthPolicy = loadPregateBirthPolicy();
      const submitBirth = (pr: number, sha: string) => submitPregateBirth(pr, sha, { store: birthStore, kinds, policy: birthPolicy });
      let birthPr = 90001;
      let birthDraft = false;
      let birthExisting = false;
      let birthSha = head;
      const birthUrl = () => `https://github.com/joosung80/elanous-agent/pull/${birthPr}`;
      const birthRunner: CmdRunner = (cmd, args) => {
        if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') return { ok: true, out: birthUrl() };
        if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return { ok: true, out: birthExisting ? birthUrl() : '' };
        if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view') {
          return { ok: true, out: JSON.stringify({ number: birthPr, state: 'OPEN', isDraft: birthDraft, headRefOid: birthSha }) };
        }
        return { ok: true, out: '' };
      };
      const manager = makePrManager(birthRunner, undefined, undefined, submitBirth);
      const upsertBirth = () => manager.upsertPr({
        branch: `hand/${birthPr}`, title: 'Synthetic birth PR', body: 'E1', commitMessage: 'E1', worktreePath: birthRoot,
      });
      const handTurn = () => pregateHandTurnEnd(birthRoot, {
        readPr: async () => ({ number: birthPr, state: 'OPEN', isDraft: birthDraft, headRefOid: birthSha }),
        enqueue: submitBirth,
      });
      const birthRows = () => birthStore.list().map(j => [j.kind, j.params.pr, j.params.head, j.status]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

      const firstCreate = upsertBirth();
      check(firstCreate.ok, 'E1', 'PR-BIRTH-PREGATE upsertPr ready PR', true, firstCreate.ok);
      birthPr = 90002;
      birthDraft = true;
      const draftCreate = upsertBirth();
      check(draftCreate.ok, 'E1', 'PR-BIRTH-PREGATE upsertPr draft PR', true, draftCreate.ok);
      await handTurn();
      birthPr = 90003;
      birthDraft = false;
      await handTurn();
      await handTurn();
      const birthAfterOpen = birthRows();
      const birthOpenWanted = [
        ['pregate-light', '90001', head, 'queued'],
        ['pregate-light', '90003', head, 'queued'],
      ];
      check(JSON.stringify(birthAfterOpen) === JSON.stringify(birthOpenWanted), 'E1', 'PR-BIRTH-PREGATE ready births queued, drafts skipped, repeats deduplicated', birthOpenWanted, birthAfterOpen);

      birthPr = 90001;
      birthExisting = true;
      birthSha = moved;
      const headMove = upsertBirth();
      check(headMove.ok, 'E1', 'PR-BIRTH-PREGATE upsertPr head move', true, headMove.ok);
      birthSha = head;
      await handTurn();
      const birthAfterMove = birthRows();
      const birthMoveWanted = [
        ['pregate-light', '90001', head, 'cancelled'],
        ['pregate-light', '90001', moved, 'queued'],
        ['pregate-light', '90003', head, 'queued'],
      ];
      check(JSON.stringify(birthAfterMove) === JSON.stringify(birthMoveWanted), 'E1', 'PR-BIRTH-PREGATE head move cancels old job and keeps stale head pinned', birthMoveWanted, birthAfterMove);
      const birthMarks = birthStore.collected('pr-birth-pregate');
      const birthMarkKeys = Object.keys(birthMarks).sort();
      check(birthMarkKeys.length === 3 && birthMarkKeys.every(k => typeof birthMarks[k] === 'number'), 'E1', 'PR-BIRTH-PREGATE identity book pins emitted heads', 3, birthMarkKeys.length);
      ctx.recorder.event('pr-birth-pregate-e1', { birthAfterOpen, birthAfterMove, marks: birthMarkKeys });
    } finally {
      rmSync(birthRoot, { recursive: true, force: true });
    }
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
