import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { collectLocalFacts } from '../../../kit/pr-facts/local-batch.js';
import { memoReceipt, orderedFactsRead, stampedCells } from '../../../kit/pr-facts/read-order.js';
import { loadPrFactsCachePolicy, signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import { sealRecord } from '../../../kit/undo-records/seal.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-KEEPS-WHAT-IT-CHECKED', title: 'A cut judge keeps its checked slices',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'checked'); mkdirSync(join(root, 'undo-records'), { recursive: true });
    // Exercise the actual runner's killed-collect recovery policy, not a copy of it.
    const runnerRoot = join(root, 'runner'), home = join(runnerRoot, 'loop-agents', 'judge-butler');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'tick-progress.json'), JSON.stringify({ pid: 99999999, startedAt: 1, phase: 'collect.prs', enteredAt: 1, phases: {} }));
    let recoveryBudget: number | undefined;
    const now = Date.now();
    const io = { nowMs: () => now, processStartMs: () => now,
      early: () => ({ collect_budget_sec: 120, collect_hard_budget_sec: 600, collect_carry_max_min: 60, tick_progress_interval_sec: 1 }),
      lock: () => ({ held: false, release() {} }),
      liveContext: (_: unknown, opts: { collect?: { hardBudgetSec: number } }) => { recoveryBudget = opts.collect?.hardBudgetSec; throw new Error('observed recovery budget'); },
      beat: () => {} } as unknown as JudgeButlerTickIo;
    try { await judgeButlerTickWith(io)({ stateRoot: runnerRoot }); }
    catch (e) { if (!(e instanceof Error) || e.message !== 'observed recovery budget') throw e; }
    if (recoveryBudget !== loadPrFactsCachePolicy().cutCollectSec) return { ok: false, diff: `runner recovery budget was ${recoveryBudget}` };
    const file = join(root, 'cache.json'), head = 'a'.repeat(40), policy = loadPrFactsCachePolicy();
    const count = policy.sweepSliceRows * 3, prs = Array.from({ length: count }, (_, i) => i + 1);
    const priorityPr = count, asks: number[] = [];
    let checks = 0, stop = false, changedReceipt = 0, changedSecurity = 0, changedReview = 0;
    const sources: CollectorDeps = { merged: new Map(prs.map(pr => [pr, head])), landedHead: () => head, prMeta: () => null,
      receiptMark: pr => `mark-${pr}-${pr === changedReceipt ? 'changed' : 'original'}`,
      receipt: pr => { asks.push(pr); return pr === changedReceipt ? { head, dir: 'new', focusedExit: 0 } as never : null; },
      security: pr => { checks++; return pr === changedSecurity ? [{ severity: 'high' }] as never : []; },
      contractReview: pr => ({ reviewCoreClear: pr !== changedReview, securityClear: true }) };
    const open = () => signingCache(root, () => null, () => {}, { file, epoch: () => 'rules', inactiveRefreshTicks: 100, ruling: () => '' });
    const seed = open(); seed.beginPass();
    for (const pr of prs) seed.begin(pr)({ pr, merged: true, landedHead: head, ledgerHead: head, files: ['src/a.ts'], receipt: null,
      securityFindings: [], reviewCoreClear: true, securityClear: true, binding: null } as PrFacts, true);
    seed.flush(true);
    const header = JSON.parse(readFileSync(file, 'utf8')); header.pass += 1000; writeFileSync(file, JSON.stringify(header));
    const proof = { kind: 'sim', ref: 'supervisors/JUDGE-KEEPS-WHAT-IT-CHECKED', status: 'new' } as const;
    const contract = { contract: 'goal-contract@1' as const, core: [{ id: 'C1', claim: 'checked', security4: 'none' as const, proof }], edges: [] };
    const cells = [{ id: 'proven', status: 'yellow', evidence: `#${priorityPr}`, contract }];
    const record: Measurement = { cell: 'proven', row: 'C1', part: 'part', rowHash: '', scene: '', sceneFiles: {}, productFiles: {}, commit: '', patch: '', firstRedLine: '', greenSeeds: [], without: 'red', server: '', time: '' };
    writeFileSync(join(root, 'undo-records', 'records.jsonl'), JSON.stringify(sealRecord(root, record)) + '\n');
    const stamped = stampedCells(root), priority = new Set(cells.filter(stamped).map(() => priorityPr));
    if (!priority.has(priorityPr)) return { ok: false, diff: 'proven cell not recognized' };
    const store = fileDeskStore(join(root, 'desk'));
    const sweep = (cache: ReturnType<typeof open>, deadline?: number, clock: () => number = () => 0) => fleetFacts({ cache, sources: { ...sources, receipt: memoReceipt(sources) }, store,
      kinds: { kinds: new Map() } as never, build: null, policyHash: null, main: null, version: 'v', priority, deadline, now: clock, pending: () => {} })(prs, true, 'cache-only');
    try { sweep(open(), undefined, () => { if (checks >= policy.sweepSliceRows * 2 + 1) { stop = true; throw new Error('cut'); } return 0; }); }
    catch (e) { if (!(e instanceof Error) || e.message !== 'cut') throw e; }
    if (!stop || asks[0] !== priorityPr) return { ok: false, diff: 'cut did not occur after priority and two full slices' };
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    if (Object.keys(saved.checks ?? {}).length < policy.sweepSliceRows * 2 || Object.keys(saved.receiptMarks ?? {}).length < policy.sweepSliceRows * 2)
      return { ok: false, diff: 'full slices lost checks or receipt marks' };
    const checkedPrs = Object.keys(saved.checks).map(Number);
    // Recreate a cut just before the proven PR is checked; the policy-sized next
    // round must spend its limited time on that PR instead of the cursor tail.
    delete saved.checks[String(priorityPr)]; writeFileSync(file, JSON.stringify(saved));
    asks.length = 0; checks = 0;
    const small = sweep(open(), policy.cutCollectSec * 1000, () => checks * policy.cutCollectSec * 1000);
    if (!small.has(priorityPr) || checks !== 1) return { ok: false, diff: 'small recovery budget did not serve the proven cell first' };
    asks.length = 0; checks = 0;
    const next = sweep(open());
    if (checkedPrs.some(pr => !next.has(pr) || asks.includes(pr))) return { ok: false, diff: 'saved checked rows were asked again or not served' };
    // A second round, ordering and the separate local reader share persisted marks.
    asks.length = 0;
    const fresh = open(), turnSources = { ...sources, receipt: memoReceipt(sources) };
    fleetFacts({ cache: fresh, sources: turnSources, store, kinds: { kinds: new Map() } as never, build: null, policyHash: null, main: null, version: 'v', pending: () => {} })(prs, true, 'cache-only');
    const batch = { store, open: () => ({ cache: open(), sources }), metaFile: join(root, 'meta.json'), repo: root, budgetMs: 1000, restMax: 1,
      mirror: () => ({ main: () => null, head: () => null, paths: () => null, ownChange: () => null, delta: () => null }) } as never;
    orderedFactsRead({ cells, pending: new Set([priorityPr]), due: new Set(), stateRoot: root, sources: turnSources, batch: () => batch, handOff: () => {} })(new Set());
    collectLocalFacts(batch, [priorityPr]);
    if (asks.length) return { ok: false, diff: `unchanged folders asked again ${asks}` };
    // The final read still checks all mutable answers, even for a row saved in a slice.
    for (const kind of ['receipt', 'security', 'review']) {
      changedReceipt = kind === 'receipt' ? priorityPr : 0; changedSecurity = kind === 'security' ? priorityPr : 0; changedReview = kind === 'review' ? priorityPr : 0;
      if (open().lookup(priorityPr, sources, true)) return { ok: false, diff: `changed ${kind} was served for signing` };
    }
    changedReceipt = changedSecurity = changedReview = 0;
    // Two independently opened writers merge disjoint rows and marks under the save lock.
    const a = open(), b = open(); a.beginPass(); b.beginPass();
    for (const [cache, pr] of [[a, 1], [b, 2]] as const) { cache.begin(pr)({ pr, merged: true, landedHead: head, ledgerHead: head, files: ['src/a.ts'], receipt: null, securityFindings: [], reviewCoreClear: true, securityClear: true, binding: null } as PrFacts, true); cache.tier(pr, sources); }
    a.flushSlice(); b.flushSlice();
    // Once more: each finds the other's save where its own had been, and keeps it.
    for (const [cache, pr] of [[a, 3], [b, 6]] as const) { cache.begin(pr)({ pr, merged: true, landedHead: head, ledgerHead: head, files: ['src/a.ts'], receipt: null, securityFindings: [], reviewCoreClear: true, securityClear: true, binding: null } as PrFacts, true); cache.tier(pr, sources); }
    a.flushSlice(); b.flushSlice();
    const modulePath = new URL('../../../kit/pr-facts/sign-cache.ts', import.meta.url).pathname;
    const concurrent = (pr: number) => new Promise<number | null>((resolve, reject) => {
      const program = `await import(${JSON.stringify(new URL('../../../kit/resource-facts/get.ts', import.meta.url).pathname)});
        const { signingCache } = await import(${JSON.stringify(modulePath)});
        const [root,file,pr,head] = process.argv.slice(1); const n = Number(pr);
        const c = signingCache(root, () => null, () => {}, {file, epoch: () => 'rules', inactiveRefreshTicks: 100, ruling: () => ''});
        c.beginPass(); c.begin(n)({pr:n,merged:true,landedHead:head,ledgerHead:head,files:['src/a.ts'],receipt:null,securityFindings:[],reviewCoreClear:true,securityClear:true},true);
        c.tier(n,{merged:new Map([[n,head]]),landedHead:()=>head,receiptMark:()=> 'concurrent-'+n,receipt:()=>null,security:()=>[],contractReview:()=>({reviewCoreClear:true,securityClear:true})}); c.flush(true);`;
      const child = spawn(process.execPath, ['-e', program, root, file, String(pr), head], { stdio: 'ignore' });
      child.on('error', reject); child.on('exit', resolve);
    });
    if ((await Promise.all([concurrent(4), concurrent(5)])).some(code => code !== 0)) return { ok: false, diff: 'concurrent save process failed' };
    const merged = JSON.parse(readFileSync(file, 'utf8'));
    if (['1', '2', '3', '6'].some(pr => !merged.receiptMarks[pr]) || !merged.receiptMarks['4'] || !merged.receiptMarks['5'] || !open().cached(1, sources) || !open().cached(2, sources)) return { ok: false, diff: 'concurrent writer lost a row or mark' };
    const lock = `${file}.save.lock`, held = open(); held.beginPass();
    const heldPr = count - 1;
    held.begin(heldPr)({ pr: heldPr, merged: true, landedHead: head, ledgerHead: head, files: ['src/a.ts'], receipt: null,
      securityFindings: [], reviewCoreClear: true, securityClear: true, binding: null } as PrFacts, true);
    held.tier(heldPr, sources); writeFileSync(lock, String(process.pid));
    held.flushSlice(); rmSync(lock); held.flushSlice();
    const afterLock = JSON.parse(readFileSync(file, 'utf8'));
    if (held.walkStats().savesSkipped < 1 || !afterLock.receiptMarks[String(heldPr)]) return { ok: false, diff: 'held save lock lost pending updates' };
    ctx.recorder.event('judge.checked-slices', { seed: ctx.seed, sliceRows: policy.sweepSliceRows, saved: checkedPrs.length, priorityPr });
    return { ok: true };
  },
}];
