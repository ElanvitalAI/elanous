import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { loadPrFactsCachePolicy, signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-TURN-SPENDS-ITS-TIME-ON-SIGNING', title: 'A checked fleet leaves time to sign',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'judge-sweep'); mkdirSync(root, { recursive: true });
    const interval = loadPrFactsCachePolicy().inactiveRefreshTicks;
    const prs = Array.from({ length: 2000 }, (_, i) => i + 1); // not-policy: a fleet-sized fixture
    const signPr = prs[0]!, changed = prs[1]!, head = 'a'.repeat(40), id = 'SIGNABLE';
    const file = join(root, 'cache.json'), testFile = 'src/kit/requirement-judge/judge-universe-ops-synthetic-test-receipt.test.ts';
    const command = `bun test ${testFile}`;
    const proof = { kind: 'test', ref: testFile, status: 'exists' } as const;
    const contract = parseGoalContract({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'new' },
      core: [{ id: 'C1', claim: 'Exercise change', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'Exercise edge', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'Run isolated test', proof: { kind: 'synthetic', ref: command, status: 'exists' } }] });
    if ('error' in contract) return { ok: false, diff: contract.error };
    let reviewChanged = false;
    const land = () => 'same';
    const receipt = { head, dir: `PREGATE-GREEN/${signPr}-${head.slice(0, 12)}-sim`, focusedFiles: 1,
      focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [testFile], grade: 'L2' as const };
    const asks: number[] = [], reviews: number[] = [];
    const deps: CollectorDeps = { merged: new Map(prs.map(pr => [pr, head])), landedHead: () => head, prMeta: () => null,
      receipt: pr => { asks.push(pr); return receipt; }, security: () => [],
      contractReview: pr => { reviews.push(pr); return { reviewCoreClear: !(pr === changed && reviewChanged), securityClear: true }; } };
    const open = () => signingCache(root, land, () => {}, { file, epoch: () => 'rules', inactiveRefreshTicks: interval, ruling: () => '' });
    const seed = open(); seed.beginPass();
    for (const pr of prs) seed.begin(pr)({ pr, merged: true, landedHead: head, ledgerHead: head, files: [testFile], securityFindings: [],
      receipt, binding: null, reviewCoreClear: true, securityClear: true } as PrFacts, true);
    seed.flush(true);
    const header = JSON.parse(readFileSync(file, 'utf8')) as { pass: number };
    header.pass += 2 * interval; writeFileSync(file, JSON.stringify(header));
    const store = fileDeskStore(join(root, 'desk'));
    const sweep = () => {
      const cache = open(), pending: number[] = [];
      const rows = fleetFacts({ cache, sources: deps, store, kinds: { kinds: new Map() } as never, build: null, policyHash: null,
        main: null, version: 'test', pending: pr => pending.push(pr) })(prs, true, 'cache-only');
      return { cache, rows, pending };
    };
    const first = sweep();
    await runTick({ now: new Date('2026-12-24T00:00:00Z'), version: null, cells: [], prFacts: first.rows, holds: [], blocks: [], hands: [] },
      { memory: fileMemory(join(root, 'first-tick')), merged: new Set(prs), readCell: () => null, freshFacts: () => new Map(), simSummaries: () => [],
        sign: () => {}, expireHolds: () => [], post: () => null,
        answerHand: () => null, escalateHand: () => null });
    asks.length = 0; reviews.length = 0; reviewChanged = true;
    const nextHeader = JSON.parse(readFileSync(file, 'utf8')) as { checks: Record<string, unknown> };
    delete nextHeader.checks[String(changed)]; writeFileSync(file, JSON.stringify(nextHeader));
    const second = sweep();
    const reasked = [...asks], reviewed = [...reviews];
    const fact = second.rows.get(signPr);
    if (!fact) return { ok: false, diff: 'signable facts were deferred' };
    const facts = new Map([[signPr, { ...fact, binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } }]]);
    let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM-H', contract: contract.value,
      evidence: `pull/${signPr} merged\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: ${command} · rc 0` };
    const ports: ButlerPorts = { memory: fileMemory(join(root, 'memory')), merged: new Set([signPr]), readCell: () => cell,
      freshFacts: () => second.cache.lookup(signPr, deps, true) ? facts : new Map(), simSummaries: () => [],
      sign: (_id, evidence) => { cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
    const tick = await runTick({ now: new Date('2026-12-24T00:00:00Z'), version: null, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
    ctx.recorder.event('judge.sweep', { first: first.rows.size, second: second.rows.size, reasked: reasked.length, reviewed: reviewed.length, signed: tick.signed });
    if (first.rows.size !== prs.length || !second.pending.includes(changed) || !reasked.includes(changed) || !reviewed.includes(changed) ||
        reasked.some(pr => pr !== changed) || reviewed.some(pr => pr !== changed) || cell.status !== 'green')
      return { ok: false, diff: `first ${first.rows.size}, pending ${second.pending.length}, asked ${reasked.length}, reviews ${reviewed.length}, signed ${JSON.stringify(tick.signed)}` };
    const old = JSON.parse(readFileSync(file, 'utf8')) as { checks: Record<string, unknown> };
    delete old.checks[String(changed)]; writeFileSync(file, JSON.stringify(old));
    const left: number[] = [], deadlineCache = open();
    const cutoff = fleetFacts({ cache: deadlineCache, sources: deps, store, kinds: { kinds: new Map() } as never,
      build: null, policyHash: null, main: null, version: 'test', pending: pr => left.push(pr), deadline: 0, now: () => 0 });
    const cheap = cutoff(prs, true, 'cache-only');
    if (!left.includes(changed) || !cheap.has(signPr)) return { ok: false, diff: 'deadline did not retain cheap rows and defer the changed row' };
    asks.length = 0; reviews.length = 0; reviewChanged = false;
    sweep();
    if (asks[0] !== changed) return { ok: false, diff: `resume began at ${asks[0]}, not ${changed}` };
    const unreadable = open();
    unreadable.begin(changed)({ ...fact, pr: changed, receipt: null }, true);
    asks.length = 0;
    unreadable.tier(changed, { ...deps, receiptMark: () => { throw new Error('unreadable'); } });
    if (!asks.includes(changed)) return { ok: false, diff: 'unreadable mark skipped the receipt source' };
    return { ok: true };
  },
}];
