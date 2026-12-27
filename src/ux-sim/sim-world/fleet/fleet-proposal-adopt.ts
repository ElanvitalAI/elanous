// Done-when: one verified adoption, one busy owner waiting and one stale closure are visible on the conductor tick.
// Done-when: recent activity, missing or RED receipts, a lane receipt and a rejected push cannot move an owner's branch.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, proposalLedgerPorts, nodePrBook, nodeReport, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { pregateLaneDir, writePregateReceipt } from '../../../kit/receipt/index.js';
import { fileReviewLedgerStore, projectReviewLedger } from '../../../kit/stage-ledger/review.js';
import type { SimWorldScenario } from '../types.js';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const createdAt = '2026-12-16T00:00:00Z';
const now = new Date('2026-12-16T02:00:00Z');
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function proposalProof(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  const policy = loadFleetConductorPolicy();
  mkdirSync(dir, { recursive: true });
  writeFileSync(ledgerPath({ dir }), JSON.stringify({ pregates: {
    1: { pr: 1, state: 'handled', tried: [], requeues: 0, at: createdAt, verifyOnly: false },
  } }));
  const closed: number[] = [];
  const comments: [number, string][] = [];
  const pushes: string[][] = [];
  const intermediate = 'c'.repeat(40);
  let raceHead = base;
  let rejected = false;
  let landed = false;
  let ids = [1, 2, 3];
  for (const pr of [101, 102, 104, 105, 106, 108, 111, 113]) {
    const receipt = { pr, head, host: 'host-a', status: pr === 106 ? 'RED' : 'LIGHT_PASS_NOT_FULL_GATE' };
    writePregateReceipt(join(pregateLaneDir('PREGATE-GREEN', root), pr + '-bbbbbbbbbbbb-host-a'), receipt, receipt);
  }
  const ports: Partial<ConductorPorts> = {
    ...proposalLedgerPorts(root, root, policy),
    proposalSnapshot: () => [
      ...ids.filter(n => !closed.includes(n + 100)).map(n => ({
        state: 'OPEN', number: n + 100, headRefName: 'fleet/proposal-' + n + '-aaaaaaaaaaaa', baseRefName: 'UX/work-' + n,
        headRefOid: head, isDraft: true, isCrossRepository: false, createdAt,
      })),
      ...ids.filter(n => n !== 3 && n !== 12).map(number => ({
        number, state: 'OPEN', headRefName: 'UX/work-' + number, title: '[UX] work',
        headRefOid: number === 10 ? 'c'.repeat(40) : base, isDraft: false, isCrossRepository: false,
        updatedAt: number === 4 ? '2026-12-16T01:59:00Z' : createdAt,
      })),
    ],
    endedParents: ns => new Map(ns.filter(n => n === 3 || n === 12 || (n === 1 && landed)).map(number =>
      [number, { number, state: number === 12 ? 'CLOSED' : 'MERGED', headRefName: 'UX/work-' + number, isCrossRepository: false }])),
    retargetProposal: n => n === 103,
    ownerBusy: (_, branch) => branch === 'UX/work-2',
    hqLaneText: () => '8| head=aaaaaaaaaaaa receipt=sealed',
    proposalGit: (args, expected) => {
      const [cmd] = args;
      if (cmd === 'push') pushes.push(args);
      const refused = cmd === 'push' && args.at(-1)?.endsWith('work-5');
      const nonAncestor = cmd === 'merge-base' && ids[0] === 11;
      // The owner pushes an intermediate ancestor after ls-remote. A plain FF would succeed.
      if (cmd === 'push' && args.at(-1)?.endsWith('work-13')) {
        raceHead = intermediate;
        rejected = expected === base && expected !== raceHead;
        if (!rejected) raceHead = head;
        return { status: rejected ? 1 : 0, stdout: '', stderr: rejected ? '[rejected] (stale info)' : '' };
      }
      const remoteHead = args[3]?.endsWith('work-13') ? raceHead : base;
      const stdout = cmd === 'ls-remote' ? remoteHead + '\t' + args[3] + (args[4] ? '\n' + head + '\t' + args[4] : '') : '';
      return { status: refused || nonAncestor ? 1 : 0, stdout,
        stderr: cmd === 'push' ? '   aaaaaaa..bbbbbbb  ' + head + ' -> ' + args.at(-1)!.split(':refs/heads/')[1] + '\n' : '' };
    },
    closeProposal: n => { closed.push(n); return true; },
    prComment: (n, body) => { comments.push([n, body]); return true; },
  };
  const d = { dir, policy, runId: 'proof', now, ports: ports as ConductorPorts };
  await nodePrBook(d);
  const tick = nodeReport(d).proposals;
  const ledger = readLedger(d);
  const first = ledger.proposalSweep;
  const review = fileReviewLedgerStore(root).read();
  const request = review.ok && projectReviewLedger(review.rows).byPr.get(1);
  const checks = [
    { ok: eq(tick, { adopted: 1, 'landed-after-adopt': 0, 'closed-stale': 0, open: 1, oldestOpenMin: 120 }) &&
        eq(tick, first?.counts) && eq(closed, [101]) && first?.rows[103]?.why === 'retargeted-to-pr-steward' &&
        first.rows[102]?.why === 'owner-busy-or-unknown', reason: 'U1 tick, busy owner or stale closure' },
    { ok: !!request && request.head === head && request.since === base && request.state === 'requested' &&
        ledger.pregates[1]?.state === 'queued' && ledger.pregates[1]?.verifyOnly === true &&
        comments.length === 0, reason: 'C1 comment or review delta' },
  ];
  landed = true;
  ids = [4, 5, 6, 7, 8, 10, 12];
  await nodePrBook(d);
  const second = readLedger(d).proposalSweep!;
  checks.push(
    { ok: second.counts?.['landed-after-adopt'] === 1 && second.rows[104]?.why === 'recent-or-unknown-activity' &&
        second.rows[108]?.why === 'lane-held-or-unread' && comments.length === 0, reason: 'C3 landing or E1 recent push / lane' },
    { ok: second.rows[105]?.why === 'moved-during-adopt' && second.rows[105].recheckHead === base && second.rows[106]?.why === 'no-sealed-green' &&
        second.rows[107]?.why === 'no-sealed-green' && eq(closed, [101, 112]) && second.rows[110]?.why === 'no-sealed-green', reason: 'E2 refused push, RED, missing or stale owner' },
  );
  ids = [11];
  await nodePrBook(d);
  checks.push({ ok: readLedger(d).proposalSweep?.rows[111]?.why === 'ancestry-unverified' && eq(pushes, [
      ['push', 'origin', head + ':refs/heads/UX/work-1'],
      ['push', 'origin', head + ':refs/heads/UX/work-5'],
    ]),
    reason: 'E2 unexpected push or force retry' });
  ids = [13];
  await nodePrBook(d);
  await nodePrBook(d); // The next sweep must not retry the push or close the draft as stale.
  const raced = readLedger(d);
  const refusals = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n')
    .map(line => JSON.parse(line)).filter(event => event.kind === 'push-refused').map(event => event.proposalPr);
  const after = fileReviewLedgerStore(root).read();
  const retry = after.ok && projectReviewLedger(after.rows).byPr.get(13);
  checks.push({ ok: raced.proposalSweep?.rows[113]?.why === 'moved-during-adopt' &&
      eq(refusals, [105, 113]) && rejected && raceHead === intermediate && pushes.length === 3 &&
      eq(pushes[2], ['push', 'origin', head + ':refs/heads/UX/work-13']) &&
      !raced.proposalSweep.rows[113].adopted && !closed.includes(113) && comments.length === 0 &&
      raced.pregates[13]?.state === 'queued' && raced.pregates[13]?.verifyOnly === true &&
      !!retry && retry.state === 'requested' && retry.head === intermediate && !retry.since,
    reason: 'push-refused: intermediate owner push must keep proposal open and recheck the new head' });
  return checks;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-PROPOSAL-ADOPT-PROOF',
  title: 'A verified proposal fast-forwards an idle owner, waits on activity and hands merged-parent drafts to PR Steward',
  async run(ctx) {
    ctx.recorder.step('fleet-proposal-adopt');
    const checks = await proposalProof(ctx.universeRoot);
    for (const check of checks) ctx.recorder.event('conductor.check', check);
    const failed = checks.find(c => !c.ok);
    return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify(checks) } : { ok: true };
  },
}];
