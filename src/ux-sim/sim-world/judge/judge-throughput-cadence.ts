import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { cardsDir } from '../../../judge-butler/cards.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { fileDeskStore, finish, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-THROUGHPUT-CADENCE',
  title: 'Classify 150 cells within budget and retry E4 only on changed inputs',
  async run(ctx) {
    const policies = lintAgentDir(cardsDir()).compiled?.policies;
    if (policies?.e4_retry_min !== 60) return { ok: false, diff: 'Expected 30s classify and hourly E4' };
    const kinds = parseJobKinds(readFileSync(join(cardsDir(), '../../policies/job-kinds.yaml'), 'utf8'));
    const memory = fileMemory(ctx.universeRoot);
    const desk = fileDeskStore(join(ctx.universeRoot, 'desk'));
    const cells = new Map<string, CellIn>(), facts = new Map<number, PrFacts>();
    const head = 'a'.repeat(40);
    const add = (i: number) => {
      const id = 'QUEUE-' + i, pr = 45000 + i;
      cells.set(id, { id, title: i <= 42 ? id + '\n- 완료 경계 증거 명령: bun test src/x.test.ts' : id,
        status: 'yellow', evidence: '#' + pr + ' merged', doneCriterion: 'core works' });
      facts.set(pr, { pr, merged: true, landedHead: head, files: ['src/release-loop/checklist-merge.ts'], securityFindings: [],
        receipt: { head, dir: 'synthetic-pregate', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 },
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } });
    };
    // Synthetic cost model, not a live trace. Spread the 12-17 08:54 totals over 150
    // full signs at the old 4 reads / 3 facts / 1 decomposition per sign. The
    // 9.8s balance models other work. Collection precedes the runner's body timer.
    let now = Date.parse('2026-12-17T08:54:00+09:00'), ms = 0, reads = 0, fresh = 0, decomposed = 0;
    const runs: string[] = [];
    const ports: ButlerPorts = {
      memory, clockMs: () => ms, merged: new Set(),
      readCell(id) { reads++; ms += 17800 / 600; return cells.get(id) ?? null; },
      freshFacts(c) { fresh++; ms += 16100 / 450; const pr = Number(c.evidence?.match(/#(\d+)/)?.[1]); return new Map([[pr, facts.get(pr)!]]); },
      async decomposeCriterion(_id, text) {
        decomposed++; ms += 122;
        return { trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] };
      },
      async judgeCriterion(input) {
        ms += 9800 / 150;
        const pass = Number(input.cellId.split('-')[1]) > 90;
        return { trusted: true, policyVersion: 'sim', requirements: [{ id: 'R1', classification: 'must', fulfilled: pass,
          evidenceIds: [input.evidence[0]!.id], gap: pass ? 'none' : 'contradicted', clause: pass ? '' : 'core works', reason: 'fixture' }] };
      },
      sign(id, evidence, _expected, actor, commit) { commit(() => cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: actor.decidedBy })); },
      desk: { collect: () => [], submit(kind, params) {
        const { job, reused, requeued } = submit(desk, kinds, { kind, params, by: 'JUDGE-BUTLER' }, now);
        if (!reused) {
          runs.push(params.cell!);
          desk.write({ ...job, status: 'running' });
          finish(desk, job.key, job.attempt, { rc: 1, outTail: 'failed check' }, now);
        }
        return { key: job.key, status: job.status, attempt: job.attempt, reused, requeued };
      } },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const tick = (build = 'build-a', signDeadlineMs: number | null = null) => {
      ms = 124700;
      reads = fresh = decomposed = runs.length = 0;
      return withPolicies(policies, () => runTick({ now: new Date(now), version: '0.4.19', build, cells: [...cells.values()],
        prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs }, { ...ports, merged: new Set(facts.keys()) }));
    };
    // Fill real refusal and submission ledgers in two batches under the desk cap.
    for (let i = 1; i <= 40; i++) add(i);
    await tick();
    for (let i = 41; i <= 90; i++) add(i);
    await tick();
    for (let i = 91; i <= 150; i++) add(i);
    now += 60_000;
    const result = await tick();
    const elapsed = ms - 124700;
    ctx.recorder.event('classify', { elapsed, reads, fresh, decomposed, signed: result.signed.length, e4: result.e4, cache: result.refusalCache });
    if (result.partial || elapsed > 30000 || result.signed.length !== 60 || result.refusalCache?.carried !== 90 ||
        result.shards?.workers.reduce((n, worker) => n + worker.signed, 0) !== 60 ||
        reads !== 180 || fresh !== 120 || decomposed !== 60 || result.e4.cooldown !== 42 || runs.length)
      return { ok: false, diff: JSON.stringify({ elapsed, reads, fresh, decomposed, signed: result.signed.length, e4: result.e4, cache: result.refusalCache }) };
    cells.set('QUEUE-1', { ...cells.get('QUEUE-1')!, evidence: '#45001 merged\nupdated receipt' });
    const changed = await tick();
    if (changed.refusalCache?.changedBy.receipt !== 1 || changed.e4.cooldown !== 41 || runs.join() !== 'QUEUE-1')
      return { ok: false, diff: JSON.stringify({ runs, e4: changed.e4, cache: changed.refusalCache }) };
    // A green awaiting attachment is eligible independently of the rejection ledger.
    for (const [id, c] of cells) if (Number(id.split('-')[1]) <= 42)
      cells.set(id, { ...c, status: 'green', evidence: c.evidence + '\nE4 대기 — pending' });
    now += 59 * 60_000;
    const boundary = await tick();
    if (boundary.e4.cooldown !== 1 || runs.length !== 40 || runs.includes('QUEUE-1')) return { ok: false, diff: 'Hourly window did not restart per cell' };
    cells.clear();
    add(1);
    const original = facts.get(45001)!;
    const moved = 'b'.repeat(40);
    facts.set(45001, { ...original, landedHead: moved, receipt: { ...original.receipt!, head: moved } });
    const headTick = await tick();
    if (headTick.refusalCache?.changedBy.head !== 1 || runs.join() !== 'QUEUE-1') return { ok: false, diff: 'New head remained pinned' };
    cells.set('QUEUE-1', { ...cells.get('QUEUE-1')!, status: 'green', evidence: '#45001 merged\nE4 대기 — pending' });
    await tick('build-b');
    if (runs.join() !== 'QUEUE-1') return { ok: false, diff: 'New build remained pinned' };
    // JUDGE-SIGN-OUTSIDE-CLASSIFY: the sign pass runs to the runner's sign deadline, not the 30 s classify slice — a queue whose
    // signs outlast classify (12-21: 266 signable · signed 0) still signs inside a long sign window.
    cells.clear(); facts.clear();
    for (let i = 301; i <= 450; i++) add(i);
    const wide = await tick('build-a', 124700 + 676_000);
    ctx.recorder.event('wide', { elapsed: ms - 124700, signed: wide.signed.length, deferred: wide.budget?.deferredSigns });
    if (wide.signed.length !== 150 || ms - 124700 <= 30000 || (wide.budget?.deferredSigns ?? 0) !== 0)
      return { ok: false, diff: 'Sign pass stopped at the classify slice: ' + JSON.stringify({ elapsed: ms - 124700, signed: wide.signed.length, deferred: wide.budget?.deferredSigns }) };
    // A cold queue must checkpoint excess work at the sign deadline instead of spending the wall budget (the deadline leaves one
    // in-flight batch's room under the 30 s body bound — started signs finish past it).
    cells.clear(); facts.clear();
    for (let i = 151; i <= 300; i++) add(i);
    const cold = await tick('build-a', 150700);
    ctx.recorder.event('cold', { elapsed: ms - 124700, signed: cold.signed.length, deferred: cold.budget?.deferredSigns });
    if (ms > 154700 || !cold.partial || !cold.signed.length || !memory.readState().signCarry?.length ||
        cold.signed.length + (cold.budget?.deferredSigns ?? 0) !== 150) return { ok: false, diff: 'Cold queue exceeded budget or lost work: ' + JSON.stringify({ ms, partial: cold.partial, signed: cold.signed.length, deferred: cold.budget?.deferredSigns, carry: memory.readState().signCarry?.length }) };
    const next = await tick('build-a', 150700);
    return next.signed.length + cold.signed.length === 150 && ms <= 154700 ? { ok: true } : { ok: false, diff: 'Carry did not drain' };
  },
}];
