import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseDeclaredRemovals } from '../../../land-guard/stale-base-revert.js';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import { appendLedger, tickLand, type LandDeps } from '../../../land-graph/land-graph.js';
import { loadIncidentPolicy } from '../../../land-graph/lane-order.js';
import { loadRepairCellPolicy } from '../../../land-graph/repair-cell.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import { loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-POLICY-PR-INTENDED-REVERT-LOOP-PROOF',
  title: 'A policy test rewrite gets one writer request and lands after a body-only correction',
  async run(ctx) {
    const measured = await runCase(ctx, 'measured');
    if (!measured.ok) return measured;
    return runCase(ctx, ctx.seed % 2 === 1 ? 'null' : 'guard error');
  },
}];

async function runCase(ctx: SimWorldScenarioContext, recheck: 'measured' | 'null' | 'guard error'): Promise<SimWorldScenarioOutcome> {
    const incident = loadIncidentPolicy();
    const policy = loadRepairPolicy();
    if (!incident || !policy) return { ok: false, diff: 'Missing land policies' };
    const assigned = ctx.seed % 2 === 1;
    const stateRoot = join(ctx.universeRoot, String(ctx.seed), ctx.engine, recheck);
    mkdirSync(stateRoot, { recursive: true });
    const path = join(stateRoot, 'org.yaml');
    const writer = assigned ? incident.coordinatorDefault : loadRepairCellPolicy().cell.owner;
    writeFileSync(path, `org:\n  duties:\n    landing: ${writer}\n`);
    const file = 'src/policy/weights.test.ts';
    const pr = { number: 47894, head: 'a'.repeat(40), base: 'main', headRef: 'change/weights',
      draft: false, state: 'OPEN' as const, title: 'Update policy expectations', author: '', files: [file, 'unrelated.ts'], body: assigned ? `Writer: ${writer}` : '' };
    const now = new Date('2026-12-19T02:30:00Z');
    const requests: string[] = [];
    const requestRecipients: string[] = [];
    const landed: string[] = [];
    const repairs: string[] = [];
    const cells: ChecklistAddInput[] = [];
    const refreshes: string[] = [];
    const originalHead = pr.head;
    const commandCase = !assigned || recheck !== 'measured';
    let commandRefused = false;
    let failedRecheck = false;
    const deps: LandDeps = {
      stateRoot, now: () => now, mode: 'live', slots: 1, incident, org: { path },
      listPrs: async () => [{ ...pr }], prNow: async () => ({ ...pr }),
      receipt: () => ({ dir: stateRoot, rawDir: stateRoot, head: pr.head, host: ctx.world, focused: [file] }),
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      smartMerge: { mergedHeads: () => [], mergedBaseHead: () => null },
      finisher: { alive: () => false, launchPregate: () => { throw new Error('Unexpected pregate'); },
        refresh: () => { refreshes.push(pr.head); pr.head = 'd'.repeat(40); return { result: 'merged', newHead: 'd'.repeat(40) }; } },
      repairCell: { policy: loadRepairCellPolicy, board: () => ({ version: 'sim', ids: new Set(cells.map(c => c.id)) }),
        add: (_, input) => { cells.push(input); } },
      staleRevert: (p, fresh) => {
        if (parseDeclaredRemovals(p.body).paths.includes(file) || (commandCase && (!commandRefused || !fresh))) return { ok: true };
        if (recheck !== 'measured') {
          failedRecheck = true;
          throw new Error(recheck === 'null' ? 'git fetch origin main failed: promisor remote' : 'guard unavailable');
        }
        return { ok: false, why: `${file}←123456789a (own)` };
      },
      post: (to, body, opts) => { if (opts?.kind === 'request') { requestRecipients.push(to); if (to === writer) requests.push(body); } },
      land: async () => {
        if (commandCase && !commandRefused) {
          commandRefused = true;
          return { rc: 11, text: `REFUSE stale-base-revert: landing ${pr.head.slice(0, 12)} would remove recent main content
  - ${file}: 2 lines from 123456789 policy
STOP stale-base-revert rc=1` };
        }
        landed.push(pr.head); return { rc: 0, text: '' };
      }, record: () => {},
    };
    const repair = () => repairRun({ stateRoot, now, policy, incident, prs: [pr], behind: () => policy.staleBehind,
      repair: t => { repairs.push(t.head); return { pr: t.pr, head: t.head, result: 'up-to-date', why: 'fixture' }; },
      post: () => {},
    });
    const first = await tickLand(deps);
    if (first.finisher?.some(o => o.kind === 'refresh')) return { ok: false, diff: `Unexpected refresh candidate (${recheck})` };
    await repair();
    if (refreshes.length || pr.head !== originalHead || (commandCase && !commandRefused) || (recheck !== 'measured' && !failedRecheck))
      return { ok: false, diff: `Land command failed to preserve the own-only head (${recheck})` };
    const replay = await tickLand({ ...deps, earlyIntegrate: () => [{
      leadPr: pr.number - 1, leadHead: 'c'.repeat(40), trailingPr: pr.number, trailingHead: pr.head,
      pairKey: 'overlap', weight: 1, level: 'strong', kind: 'file', files: [file], concepts: [], basis: 'push', reason: 'same file',
    }] });
    await repair();
    if (replay.earlyIntegrated?.length || refreshes.length) return { ok: false, diff: 'Overlap refreshed a refused head' };
    const [cell] = cells;
    if (cells.length !== 1 || !cell?.body?.includes(`Intended removal: ${file} (<reason>)`) || cell.body.includes('Intended removal: unrelated.ts') || cell.body.includes('next: check out'))
      return { ok: false, diff: 'Replacement writer did not receive the body correction' };
    const claim = cell.contract?.core[0]?.claim;
    if (!claim?.includes('same head') || !claim.includes('restore') || !claim.includes('PR body') || claim.includes('origin/main') || cell.doneCriterion !== claim)
      return { ok: false, diff: `Inconsistent repair contract: ${claim}` };
    ctx.recorder.event('refusal-replayed', { assigned, requests: requests.length, repairs: repairs.length, landed: landed.length });
    const receivedCandidate = requests[0]?.includes(`Intended removal: ${file}`) ? file : null;
    if (!receivedCandidate)
      return { ok: false, diff: `E1: expected the finished writer's replacement ${writer} to receive candidate ${file}; observed recipients ${JSON.stringify(requestRecipients)} and candidate ${JSON.stringify(receivedCandidate)}.` };
    if (requests.length !== 1 || !requests[0]?.includes(`Intended removal: ${file}`))
      return { ok: false, diff: `C1: expected one intended-removal request to ${writer}; observed recipients ${JSON.stringify(requestRecipients)} and ${requests.length} matching requests.` };
    if (repairs.length || landed.length || requests.length !== 1 || !requests[0]?.includes(`Intended removal: ${file}`))
      return { ok: false, diff: JSON.stringify({ requests, repairs, landed }) };
    pr.body += `\nIntended removal: ${receivedCandidate} (expectations follow the new weights)`;
    await tickLand(deps);
    if (landed.join() !== pr.head) return { ok: false, diff: 'Body correction did not land the original head' };
    if (parseDeclaredRemovals(pr.body).paths.join() !== file || landed.join() !== originalHead)
      return { ok: false, diff: `E1: expected candidate ${file} declared and original head ${originalHead} landed; observed declarations ${JSON.stringify(parseDeclaredRemovals(pr.body).paths)} and landed ${JSON.stringify(landed)}.` };
    const laterHead = 'b'.repeat(40);
    pr.head = laterHead;
    await repair();
    if (repairs.join() !== pr.head) return { ok: false, diff: 'A later head inherited the refusal' };
    const refusal = { at: now.toISOString(), mode: 'live' as const, pr: pr.number, head: 'e'.repeat(40),
      event: 'refused' as const, cls: 'stale-base-revert' as const, why: `${file}←123456789a (own)` };
    pr.head = refusal.head;
    appendLedger(stateRoot, refusal);
    await repair();
    if (repairs.join() !== laterHead) return { ok: false, diff: 'Own refusal did not pause repair' };
    appendLedger(stateRoot, { ...refusal, why: assigned ? `${refusal.why}, other.ts←123456789b (not own)` : 'untagged' });
    await repair();
    if (repairs.length !== 2 || repairs[1] !== pr.head) return { ok: false, diff: 'Later non-own refusal did not reopen repair' };
    ctx.recorder.event('same-head-landed', { landed, repairs });
    return { ok: true };
}
