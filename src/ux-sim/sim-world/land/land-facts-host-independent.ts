import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import { readFocused } from '../../../land-graph/receipt-evidence.js';
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runLandFactsJob } from '../../../kit/gate-desk/live.js';
import { dispatchOnce, fileDeskStore, finish, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { collectFactsAtHq, factsDesk, readFactsCache, gatherPrFactsLocal, toDecideFacts, type CollectedPrFacts } from '../../../land-graph/decide-fanout.js';
import { decide, isDocOnly, readHolds, tickLand, vetoFor, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-FACTS-HOST-INDEPENDENT',
  title: 'Git-only worker and HQ facts agree with inline decisions',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-qb', 'main');
    git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(repo, 'base.txt'), 'base\n'); git('add', '.'); git('commit', '-qm', 'base');
    const mainSha = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'change.txt'), 'change\n'); git('add', '.'); git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD');
    const pr: PrInfo = { number: 1, head, base: 'main', draft: false, state: 'OPEN', title: 'Synthetic change', author: 'sim', files: ['change.txt'] };
    const bin = join(root, 'worker-bin'); mkdirSync(bin);
    symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), join(bin, 'git'));
    const job = { params: { pr: String(pr.number), head, main: mainSha, fp: 'sim' }, host: 'sim-worker', key: 'sim-job' };
    const runRemote: Parameters<typeof runLandFactsJob>[2] = (_commit, argv) => {
      const env = { ...process.env, PATH: bin, HOME: join(root, 'empty-worker-home') };
      for (const key of Object.keys(env)) if (key.startsWith('ELANOUS_')) delete (env as Record<string, string | undefined>)[key];
      const child = spawnSync(process.execPath, [resolve(import.meta.dir, '../../../../', argv[1]!), argv[2]!], {
        cwd: repo, env,
      });
      return { kind: 'ran', rc: child.status ?? 1, stdout: child.stdout ?? Buffer.alloc(0), stderr: child.stderr ?? Buffer.alloc(0), commit: mainSha, host: job.host, ms: 0 };
    };
    const result = runLandFactsJob(job as never, root, runRemote);
    if (!('receiptPath' in result) || !result.receiptPath) return { ok: false, reason: 'worker job failed', diff: JSON.stringify(result) };
    const worker = JSON.parse(readFileSync(result.receiptPath, 'utf8')) as CollectedPrFacts;
    const cli = await simCli(['--test', root, '--config-dir', join(root, 'config'), 'land', 'hold', String(pr.number), '--reason', 'synthetic hold', '--by', 'JUD'], { mode: 'spawn', stateRoot: root, configRoot: join(root, 'config'), allowPaths: [['land', 'hold']] });
    if (cli.exitCode !== 0) return { ok: false, reason: 'isolated hold command failed', diff: cli.stderr };
    const hold = vetoFor({ judHold: () => null } as never, readHolds(join(root, 'config')), pr);
    const receiptDir = join(root, 'receipt'); mkdirSync(receiptDir);
    const raw = ' 1 pass\n 0 fail\n';
    writeFileSync(join(receiptDir, 'focused.raw'), raw);
    writeFileSync(join(receiptDir, 'receipt.json'), JSON.stringify({ pr: pr.number, head, host: 'sim', focused: ['test/example.test.ts'], steps: [{ name: 'focused', exit: 0 }], rawSha256: { 'focused.raw': createHash('sha256').update(raw).digest('hex') } }));
    const receipt = readPregateReceipt(receiptDir, { expectedPr: pr.number });
    if (!receipt) return { ok: false, reason: 'HQ receipt unreadable', diff: receiptDir };
    const deps = { receipt: () => readPregateReceipt(receiptDir, { expectedPr: pr.number }), olderReceiptHead: () => null, focused: readFocused, security: () => [] };
    const input = { mainSha, fp: 'sim', hold, basePr: null, now: new Date('2026-12-10T00:00:00Z'), reviewHoldOf: () => null };
    const context = { pr, hold, basePr: null, landedBefore: false };
    const actual = decide(toDecideFacts(collectFactsAtHq(worker, pr, deps, input), context));
    const inline = decide(toDecideFacts(gatherPrFactsLocal(pr, deps, input), context));
    const freeInput = { ...input, hold: null };
    const freeContext = { ...context, hold: null };
    const free = decide(toDecideFacts(collectFactsAtHq(worker, pr, deps, freeInput), freeContext));
    const inlineFree = decide({ pr, receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 }, hold: null, security: [], landedBefore: false });
    const draft = { ...pr, draft: true };
    const edge = decide(toDecideFacts(collectFactsAtHq(worker, draft, deps, freeInput), { ...freeContext, pr: draft }));
    const legacy = gatherPrFactsLocal(pr, deps, input);
    const unchanged = collectFactsAtHq(legacy, pr, deps, input) === legacy;
    const docPr = { ...pr, files: ['docs/change.md'] };
    const docWorker = { ...worker, git: { files: docPr.files } };
    const docReceipt = { ...receipt, focused: [], grade: 'L0' as const, focusedExit: null };
    const docDeps = { ...deps, receipt: () => docReceipt };
    const docFanout = decide(toDecideFacts(collectFactsAtHq(docWorker, pr, docDeps, freeInput), freeContext));
    const docInline = decide(toDecideFacts(gatherPrFactsLocal(docPr, docDeps, freeInput), { ...freeContext, pr: docPr }));
    const staleInline = decide(toDecideFacts(gatherPrFactsLocal(pr, docDeps, freeInput), freeContext));
    if (JSON.stringify(docFanout) !== JSON.stringify(docInline) || docFanout.action !== 'land' || staleInline.cls !== 'no-focused-stage') {
      return { ok: false, reason: 'worker paths do not drive document decision', diff: JSON.stringify({ docFanout, docInline, staleInline }) };
    }
    git('branch', 'parent');
    mkdirSync(join(repo, 'docs'));
    writeFileSync(join(repo, 'docs', 'child.md'), 'child\n'); git('add', '.'); git('commit', '-qm', 'child');
    const childHead = git('rev-parse', 'HEAD');
    const childPr: PrInfo = { ...pr, head: childHead, base: 'parent', files: ['docs/child.md'] };
    const childJob = { ...job, key: 'child-job', params: { ...job.params, head: childHead, base: 'parent' } };
    const childResult = runLandFactsJob(childJob as never, root, runRemote);
    if (!('receiptPath' in childResult) || !childResult.receiptPath) return { ok: false, reason: 'stacked worker failed', diff: JSON.stringify(childResult) };
    const childWorker = JSON.parse(readFileSync(childResult.receiptPath, 'utf8')) as CollectedPrFacts;
    const childDeps = { ...docDeps, receipt: () => ({ ...docReceipt, head: childHead }) };
    const childContext = { ...freeContext, pr: childPr };
    const childFanout = decide(toDecideFacts(collectFactsAtHq(childWorker, childPr, childDeps, freeInput), childContext));
    const childInline = decide(toDecideFacts(gatherPrFactsLocal(childPr, childDeps, freeInput), childContext));
    const parentInline = decide(toDecideFacts(gatherPrFactsLocal(pr, docDeps, freeInput), freeContext));
    if (JSON.stringify(childWorker.git?.files) !== JSON.stringify(['docs/child.md']) || JSON.stringify(childFanout) !== JSON.stringify(childInline) || childInline.cls !== 'waits-on-base' || !isDocOnly(childWorker.git?.files ?? []) || isDocOnly(pr.files) || parentInline.cls !== 'no-focused-stage') {
      return { ok: false, reason: 'stacked PR base differs from inline', diff: JSON.stringify({ files: childWorker.git?.files, childFanout, childInline, parentInline }) };
    }
    git('checkout', '-q', '--detach', mainSha);
    mkdirSync(join(repo, ' docs'));
    writeFileSync(join(repo, ' docs', 'change.txt'), 'space\n'); git('add', '.'); git('commit', '-qm', 'space');
    const spaceHead = git('rev-parse', 'HEAD');
    const spacePr: PrInfo = { ...pr, head: spaceHead, files: [' docs/change.txt'] };
    const spaceJob = { ...job, key: 'space-job', params: { ...job.params, head: spaceHead, base: 'main' } };
    const spaceResult = runLandFactsJob(spaceJob as never, root, runRemote);
    if (!('receiptPath' in spaceResult) || !spaceResult.receiptPath) return { ok: false, reason: 'space worker failed', diff: JSON.stringify(spaceResult) };
    const spaceWorker = JSON.parse(readFileSync(spaceResult.receiptPath, 'utf8')) as CollectedPrFacts;
    const spaceDeps = { ...docDeps, receipt: () => ({ ...docReceipt, head: spaceHead }) };
    const spaceContext = { ...freeContext, pr: spacePr };
    const spaceFanout = decide(toDecideFacts(collectFactsAtHq(spaceWorker, spacePr, spaceDeps, freeInput), spaceContext));
    const spaceInline = decide(toDecideFacts(gatherPrFactsLocal(spacePr, spaceDeps, freeInput), spaceContext));
    if (JSON.stringify(spaceWorker.git?.files) !== JSON.stringify([' docs/change.txt']) || JSON.stringify(spaceFanout) !== JSON.stringify(spaceInline) || spaceInline.cls !== 'no-focused-stage') {
      return { ok: false, reason: 'leading space path differs from inline', diff: JSON.stringify({ files: spaceWorker.git?.files, spaceFanout, spaceInline }) };
    }
    ctx.recorder.event('land.facts.review', { child: childWorker.git, childFanout, childInline, parentInline, space: spaceWorker.git, spaceFanout, spaceInline });
    const tree = resolve(import.meta.dir, '../../../..');
    const policy = { ...parseLandTrainPolicy(readFileSync(join(tree, 'graphs/policies/land-train.yaml'), 'utf8')).decide!, mode: 'fanout' as const };
    const kinds = parseJobKinds(readFileSync(join(tree, 'graphs/policies/job-kinds.yaml'), 'utf8'));
    const stateRoot = join(root, 'config');
    const store = fileDeskStore(join(root, 'desk'), () => input.now.getTime());
    const desk = factsDesk(store, kinds, { policy, nowMs: () => input.now.getTime() });
    const tickDeps: LandDeps = { ...deps, now: () => input.now, stateRoot, mode: 'live', slots: 1,
      listPrs: async () => [pr], prNow: async () => pr, land: async () => { throw new Error('held PR must not land'); },
      post: () => {}, record: () => {}, decidePolicy: policy, factsDesk: desk,
      incremental: { mainSha: () => mainSha, mainChangedFiles: () => null, receiptFingerprint: () => 'receipt' } };
    const first = await tickLand(tickDeps);
    dispatchOnce(store, kinds, { nowMs: input.now.getTime(), runnerHost: 'sim-runner', alive: () => true, kill: () => {},
      room: () => [{ host: 'sim-worker', free: 1, roles: ['test'] }], registryHosts: () => new Set(['sim-worker']), launch: () => process.pid });
    const running = store.list().find(j => j.kind === 'land-facts' && j.status === 'running');
    if (!running) return { ok: false, reason: 'fact job not dispatched', diff: JSON.stringify({ first, jobs: store.list() }) };
    const executed = runLandFactsJob(running, stateRoot, runRemote);
    if (!('receiptPath' in executed) || !executed.receiptPath) return { ok: false, reason: 'dispatched worker failed', diff: JSON.stringify(executed) };
    finish(store, running.key, running.attempt, executed, input.now.getTime());
    const fanoutTick = await tickLand(tickDeps);
    const inlineRoot = join(root, 'inline'); mkdirSync(join(inlineRoot, 'land-graph'), { recursive: true });
    copyFileSync(join(stateRoot, 'land-graph', 'holds.json'), join(inlineRoot, 'land-graph', 'holds.json'));
    const inlineTick = await tickLand({ ...tickDeps, stateRoot: inlineRoot, factsDesk: null });
    const fanoutDecision = fanoutTick.decisions.find(d => d.pr === pr.number);
    const inlineDecision = inlineTick.decisions.find(d => d.pr === pr.number);
    ctx.recorder.event('land.facts', { git: worker.git, actual, inline, free, inlineFree, edge, hold, unchanged, first, fanoutDecision, inlineDecision });
    if (fanoutTick.factsDesk?.reduced !== 1 || JSON.stringify(fanoutDecision) !== JSON.stringify(inlineDecision) || fanoutDecision?.action !== 'hold') {
      return { ok: false, reason: 'tick fanout differs from inline', diff: JSON.stringify({ first, fanoutTick, inlineTick }) };
    }
    const expected = { files: ['change.txt'] };
    if (JSON.stringify(worker.git) !== JSON.stringify(expected) || JSON.stringify(actual) !== JSON.stringify(inline) || actual.action !== 'hold' || actual.why !== 'hold by JUD: synthetic hold' || JSON.stringify(free) !== JSON.stringify(inlineFree) || free.action !== 'land' || edge.action !== 'skip' || edge.why !== 'draft' || !unchanged) {
      return { ok: false, reason: 'worker or HQ decision differs', diff: JSON.stringify({ worker: worker.git, actual, inline, free, inlineFree, edge, hold, unchanged }) };
    }
    const stackRoot = join(root, 'stack'); mkdirSync(stackRoot);
    const stackStore = fileDeskStore(join(root, 'stack-desk'), () => input.now.getTime());
    const stackDesk = factsDesk(stackStore, kinds, { policy, nowMs: () => input.now.getTime() });
    let parentHead = head;
    const stackChild = childPr;
    const parent: PrInfo = { ...pr, number: 2, headRef: 'parent', draft: true };
    const stackDeps: LandDeps = { ...tickDeps, ...childDeps, stateRoot: stackRoot, factsDesk: stackDesk,
      listPrs: async () => [{ ...parent, head: parentHead }, stackChild], prNow: async n => n === parent.number ? { ...parent, head: parentHead } : stackChild };
    const runStackJob = async () => {
      const pending = await tickLand(stackDeps);
      dispatchOnce(stackStore, kinds, { nowMs: input.now.getTime(), runnerHost: 'sim-runner', alive: () => true, kill: () => {},
        room: () => [{ host: 'sim-worker', free: 1, roles: ['test'] }], registryHosts: () => new Set(['sim-worker']), launch: () => process.pid });
      const runningJob = stackStore.list().find(j => j.kind === 'land-facts' && j.status === 'running');
      if (!runningJob) throw new Error(`stack job missing: ${JSON.stringify(pending)}`);
      const completed = runLandFactsJob(runningJob, stackRoot, runRemote);
      if (!('receiptPath' in completed) || !completed.receiptPath) throw new Error(`stack worker failed: ${JSON.stringify(completed)}`);
      finish(stackStore, runningJob.key, runningJob.attempt, completed, input.now.getTime());
      const tick = await tickLand(stackDeps);
      return { tick, job: runningJob, facts: JSON.parse(readFileSync(completed.receiptPath, 'utf8')) as CollectedPrFacts };
    };
    const before = await runStackJob();
    git('checkout', '-q', 'parent'); git('merge', '-q', '--ff-only', childHead);
    writeFileSync(join(repo, 'parent-next.txt'), 'next\n'); git('add', '.'); git('commit', '-qm', 'parent advances');
    parentHead = git('rev-parse', 'HEAD');
    const after = await runStackJob();
    const stackInlineRoot = join(root, 'stack-inline'); mkdirSync(stackInlineRoot);
    const inlineChild = { ...childPr, files: [] };
    const stackInline = await tickLand({ ...stackDeps, stateRoot: stackInlineRoot, factsDesk: null,
      listPrs: async () => [{ ...parent, head: parentHead }, inlineChild], prNow: async n => n === parent.number ? { ...parent, head: parentHead } : inlineChild });
    const afterDecision = after.tick.decisions.find(d => d.pr === childPr.number);
    const stackInlineDecision = stackInline.decisions.find(d => d.pr === childPr.number);
    const cached = Object.values(readFactsCache(stackRoot).entries);
    ctx.recorder.event('land.facts.parent-advance', { before: before.facts.git, after: after.facts.git, afterDecision, stackInlineDecision });
    if (before.job.params.base_sha !== head || after.job.params.base_sha !== parentHead || before.job.params.fp === after.job.params.fp ||
      JSON.stringify(before.facts.git?.files) !== JSON.stringify(['docs/child.md']) || JSON.stringify(after.facts.git?.files) !== '[]' ||
      !cached.some(f => f.fp === after.job.params.fp && f.git?.files.length === 0) ||
      after.tick.factsDesk?.reduced !== 1 || JSON.stringify(afterDecision) !== JSON.stringify(stackInlineDecision)) {
      return { ok: false, reason: 'parent head advance reused stale facts or differs from inline', diff: JSON.stringify({ before, after, stackInlineDecision, cached }) };
    }
    return { ok: true };
  },
}];
