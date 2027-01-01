import { expect, test } from 'bun:test';
import { dirname, join } from 'node:path';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { capsuleRepoContext } from '../../../loop-agent/v3/scale-dispatch.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { spawnSync } from 'node:child_process';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { loadFleetConductorPolicy, nodeExecution, nodeWrite, nodeVerify, nodePlace, nodeHarvest, nodePregate, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { localFocusedRaw, parseFocused } from '../../../land-graph/receipt-evidence.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { livePrTriagePolicy } from '../../../kit/pr-aging/index.js';
import { findSameHeadPregateReceipt, pregateLaneDir } from '../../../kit/receipt/index.js';
import { triageBoard, triageCountOnce, triageRunOnce } from '../../../cli/land-graph-cli.js';
import { tickLand, type PrInfo } from '../../../land-graph/land-graph.js';

for (const { enabled, offset } of [{ enabled: false, offset: 1 }, { enabled: false, offset: 2 }, { enabled: true, offset: 2 }]) test(
  `GOAL-LAND-REPAIR-48595-PROOF: conductor repair ${enabled ? 'enabled → GREEN → land' : `disabled → unchanged head, main-merged ${offset === 1 ? 'GREEN' : 'RED'}`}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'lead-desk-'));
  const world = new GitWorld({
    'src/base.ts': 'export const base = 0;\n',
    'scripts/ci-typecheck-changed.ts': `process.exit(Bun.spawnSync([${JSON.stringify(join(process.cwd(), 'node_modules/.bin/tsgo'))}, '--ignoreConfig', '--noEmit', '--skipLibCheck', 'src/example-48595.ts']).exitCode);`,
  });
  try {
    const now = Date.now();
    const old = new Date(now - 6 * 3_600_000);
    const prs: PrInfo[] = [48595, 2, 3, 4].map((number, i) => ({
      number, head: 'abcd'[i]!.repeat(40), headRef: `test/repair-${number}`, base: 'main', state: 'OPEN',
      draft: false, title: `Change ${number}`, author: '', files: [`src/example-${number}.ts`],
    }));
    const host = 'synthetic';
    const store = liveDeskStore(root);
    const target = prs[0]!;
    const branch = target.headRef!;
    world.checkout(branch, 'main');
    world.write({
      'src/example-48595.ts': `import { base } from './base'; export const answer = base + ${enabled ? 2 : offset};\n`,
      'src/example-48595.test.ts': "import { test, expect } from 'bun:test'; import { answer } from './example-48595'; test('uses main and PR changes', () => expect(answer).toBe(42));\n",
    });
    const original = world.commit('PR adds one');
    world.a(['push', 'origin', branch]);
    prs[0] = { ...target, head: original };
    const pregate = (head: string) => {
      world.l(['fetch', 'origin']);
      world.l(['checkout', '--detach', head]);
      const { job } = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'PR-LEAD', params: { pr: String(target.number), head } }, now);
      return runPregateLightJob({ ...job, host }, {
        stateRoot: root, seatState: root, timeoutMs: 10000, ratchet: null,
        ensureCommit: (_, sha) => ({ ok: world.l(['rev-parse', 'HEAD']) === sha }),
        runRemote: (_, script, timeout) => {
          const r = spawnSync(process.execPath, ['-e', script], { cwd: world.land, encoding: 'utf8', timeout });
          return { kind: 'done', rc: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
        },
      });
    };
    const red = pregate(original);
    expect(red).toMatchObject({ rc: 1 });
    if (!('receiptPath' in red) || !red.receiptPath) throw Error('missing RED');
    expect(red.outTail).toContain('focused=1');
    const main = world.onMain({ 'src/base.ts': 'export const base = 41;\n' });
    expect(red.outTail).toContain('changed-tsc=0');
    utimesSync(red.receiptPath, old, old);
    expect(findSameHeadPregateReceipt(root, target.number, original)).toBeNull();
    for (const p of prs.slice(1)) {
      const dir = join(pregateLaneDir('PREGATE-RED', root), `${p.number}-${p.head.slice(0, 12)}-${host}`);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, 'receipt.json');
      writeFileSync(file, JSON.stringify({ pr: p.number, head: p.head, host, status: 'RED', steps: [{ name: 'changed-tsc', exit: 1 }] }));
      if (p.number !== 3) utimesSync(file, old, old);
    }
    const queue = join(root, 'queue');
    writeFileSync(queue, '');
    const deps = { stateRoot: root, now: () => new Date(now), listPrs: async () => prs, headTimes: () => new Map(prs.map(p => [p.head, +old])) };
    const board = [{ id: 'LAND-REPAIR-48595', title: 'Repair', status: 'yellow' as const, updatedAt: old.toISOString(), updatedBy: host }];
    const src = { board, seatRoot: root, cellOf: () => null, reviewFail: (p: PrInfo) => p.number === 4, reviewMust: () => null };
    const count = await triageCountOnce(deps, livePrTriagePolicy()!, src);
    expect(count.kpi.breaches).toEqual([]);
    expect(count.dup.pairs).toBe(0);
    expect(count.outcome).toBe('due');
    const run = (snapshot: ReturnType<typeof triageBoard> = board) => triageRunOnce(deps,
      livePrTriagePolicy()!, new Date(now), { force: true, enabled: true, started: Date.now() },
      () => ({ ready: () => ({ ok: false }), close: () => ({ ok: false }), alive: () => false,
        incidents: rows => ({ opened: [], open: rows.length }), notifySuperseded: () => ({ ok: false }) }),
      { queue, facts: new Map(), board: snapshot, decide: () => ({ choice: 'keep', rationale: 'fixture', confidence: 1 }) },
      src);
    // Only stale candidates are an owned repair and a stack parent.
    const child = prs[2]!;
    prs[2] = { ...child, base: prs[1]!.headRef! };
    for (let i = 0; i < 2; i++) {
      expect((await triageCountOnce(deps, livePrTriagePolicy()!, src)).outcome).toBe('idle');
      await run();
      expect(store.list().filter(j => j.kind === 'pr-repair')).toHaveLength(0);
    }
    const unreadable = triageBoard(() => { throw Error('board unavailable'); });
    expect(board[0]?.id).toBe('LAND-REPAIR-48595');
    expect((await triageCountOnce(deps, livePrTriagePolicy()!, { ...src, board: unreadable })).outcome).toBe('idle');
    await run(unreadable);
    expect(store.list().filter(j => j.kind === 'pr-repair')).toHaveLength(0);
    board.length = 0;
    prs[2] = child;
    expect((await run()).inventory?.untouchedAfterFail).toEqual([2, 4, 48595]);
    await run();
    const jobs = store.list().filter(j => j.kind === 'pr-repair');
    expect(jobs.map(j => j.params.pr).sort()).toEqual(['2', '48595']);
    const path = snapshotPath(root, { slug: capsuleRepoContext().env?.GH_REPO ?? null });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ v: 1, fetchedAt: now, prs: prs.map(p => ({
      number: p.number, headRefOid: p.head, headRefName: p.number === 2 ? 'test/moved' : p.headRef,
      baseRefName: p.base, isCrossRepository: false, files: p.files.map(path => ({ path })),
    })) }));
    const ledgerPath = join(root, 'loop-agents/fleet-conductor/ledger.json');
    const owner = 'LAND-REPAIR-48595';
    const prior = { id: owner, status: 'placed', repairHead: main, at: new Date(now).toISOString() };
    mkdirSync(dirname(ledgerPath), { recursive: true });
    writeFileSync(ledgerPath, JSON.stringify({ goals: { [owner]: prior } }));
    const pending = jobs.find(j => j.params.pr === '48595')!;
    store.write({ ...pending, status: 'running', host, startedAt: pending.queuedAt });
    expect(runJobOnce(root, pending.key, () => now)).toMatchObject({ status: 'queued' });
    expect(JSON.parse(readFileSync(ledgerPath, 'utf8')).goals[owner]).toEqual(prior);
    writeFileSync(ledgerPath, JSON.stringify({ goals: { [owner]: { ...prior, status: 'done' } } }));
    for (const job of jobs) {
      store.write({ ...job, status: 'running', host, startedAt: job.queuedAt });
      expect(runJobOnce(root, job.key, () => now)?.result?.rc).toBe(job.params.pr === '2' ? 1 : 0);
    }
    const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
    expect(Object.values(ledger.goals)).toMatchObject([{ status: 'routed', repairHead: prs[0]!.head.slice(0, 12) }]);

    const dir = dirname(ledgerPath);
    const runId = crypto.randomUUID();
    const unexpected = () => { throw Error('unexpected conductor port'); };
    let summary = '';
    let result: ReturnType<typeof pregate> | undefined;
    const ports: ConductorPorts = {
      boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, readBatch: unexpected,
      prReady: unexpected, mail: unexpected, launch: unexpected, accountPin: unexpected, pregatePoll: unexpected,
      brain: async () => null, hosts: () => [host],
      missionAvailable: () => ({ door: 'native', why: 'isolated worker' }),
      prView: pr => pr === target.number ? { state: 'OPEN', isDraft: false, title: target.title, branch, head: world.remoteHead(branch), labels: ['delegates:fleet'] } : null,
      launchMission: (_, batch, prompt, _launch, pr) => {
        if (!pr || !prompt.includes(`Repair PR #${pr}.`) || !prompt.includes(`CHILD_RESULT ${owner} `)) return unexpected();
        const view = ports.prView(pr)!;
        // Stand in for the mission worker only. The conductor selects the PR and verifies its pushed head.
        let head = view.head;
        if (enabled) {
          world.mergeMainInto(view.branch!);
          world.write({ 'src/example-48595.ts': "import { base } from './base'; export const answer = base + 1;\n" });
          head = world.commit('repair answer');
          world.a(['push', 'origin', view.branch!]);
        }
        summary = `CHILD_RESULT ${owner} pr=${pr} head=${head}`;
        return { ok: true, id: batch };
      },
      readMission: () => ({ status: 'done', summary }),
      pregateStart: pr => {
        result = pregate(ports.prView(pr)!.head);
        return { ok: true, detail: 'local pregate' };
      },
    };
    const loaded = loadFleetConductorPolicy();
    // source: #66063 — fixture turns the capsule share off for deterministic mission placement
    const policy = { ...loaded, yield: { ...loaded.yield, capsuleShare: 0 } };
    const conductor = { dir, runId, now: new Date(now), policy, ports };
    expect(await nodeWrite(conductor)).toMatchObject({ written: [owner + ':template'] });
    expect(nodeVerify(conductor)).toMatchObject({ pass: [owner] });
    nodeExecution(conductor);
    expect(nodePlace(conductor).outcome).toBe('placed');
    expect(Object.values(readLedger(conductor).batches)[0]?.repairHeads?.[owner]).toBe(original);
    const harvested = nodeHarvest(conductor);
    if (!enabled) {
      expect(harvested.queued).toEqual([]);
      expect(world.remoteHead(branch)).toBe(original);
      const unchanged = pregate(world.remoteHead(branch));
      if (offset === 1) {
        expect(unchanged).toMatchObject({ rc: 0 });
        expect('outTail' in unchanged && unchanged.outTail).toContain('focused=0');
      } else {
        expect(unchanged).toMatchObject({ rc: 1 });
        expect('outTail' in unchanged && unchanged.outTail).toContain('focused=1');
      }
      console.log(runId, 'repair disabled', 'outTail' in unchanged && unchanged.outTail);
      return;
    }
    expect(harvested.queued).toEqual([target.number]);
    expect(nodePregate(conductor).started).toEqual({ [target.number]: host });
    const repaired = { ...target, head: world.remoteHead(branch) };
    const green = result!;
    console.log({ runId, job: pending.key, receipt: store.read(pending.key)?.result, repairHead: ledger.goals[owner].repairHead, head: repaired.head, green: 'outTail' in green && green.outTail });
    expect(green).toMatchObject({ rc: 0 });
    expect(repaired.head).not.toBe(original);
    for (const parent of [main, original]) expect(world.landRun(['merge-base', '--is-ancestor', parent, repaired.head]).status).toBe(0);
    expect('outTail' in green && green.outTail).toContain('focused=0');
    expect(findSameHeadPregateReceipt(root, target.number, repaired.head)).toMatchObject({ head: repaired.head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    const org = join(root, 'org.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const reviewedHeads: string[] = [];
    const tick = await tickLand({ stateRoot: root, now: () => new Date(now), mode: 'live', slots: 1, org: { path: org },
      deskSubmitRetire: true, listPrs: async () => [repaired], prNow: async () => repaired,
      receipt: (pr, head) => findSameHeadPregateReceipt(root, pr, head), olderReceiptHead: () => null,
      reviewHold: pr => { reviewedHeads.push(pr.head); return { admit: true, via: 'clear', why: 'review passed on repaired head' }; },
      focused: r => parseFocused(localFocusedRaw(r) ?? ''), security: () => [], post: () => {}, record: () => {},
      land: async () => { throw new Error('only the train can land'); } });
    expect(tick.decisions[0]).toMatchObject({ pr: 48595, action: 'land' });
    expect(reviewedHeads).toContain(repaired.head);
  } finally { world.dispose(); rmSync(root, { recursive: true, force: true }); }
});
