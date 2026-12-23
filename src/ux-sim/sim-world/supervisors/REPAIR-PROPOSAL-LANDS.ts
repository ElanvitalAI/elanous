// REPAIR-PROPOSAL-LANDS — a repair of a PR that another seat owns goes to a new draft on main. Nobody asked for its check, so it stayed a draft:
// of 400 such drafts 15 were ever taken, and on 12-23 six finished repairs added six open PRs and no landing. The draft now gets its check, is
// readied on GREEN and lands as its own PR, and the owner's PR is closed after it. The scene runs the real harvest, pregate and pass nodes.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, nodePass, nodePregate, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'REPAIR-PROPOSAL-LANDS';
const base = 'a'.repeat(40), head = 'b'.repeat(40), moved = 'c'.repeat(40), older = 'd'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL, title: 'A finished repair on main is checked, lands as its own PR and closes the PR it continues',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'), policy = loadFleetConductorPolicy();
    mkdirSync(dir, { recursive: true });
    writeFileSync(ledgerPath({ dir }), JSON.stringify({ goals: {}, batches: {}, pregates: Object.fromEntries([[106, 'queued', null], [107, 'red', older], [111, 'handled', head], [112, 'queued', null]].map(([pr, state, at]) =>
      [pr, { pr, cell: null, world: null, version: null, state, tried: [], requeues: 0, head: at, repairCell: 'X', at: '2026-12-23T00:00:00Z' }])) }));
    // 1 lands whole · 2 moved after the repair · 3 has a repair without its commits · 4 moved before the check · 5 is read without a body
    // 6 already waits for its check · 7 has a RED from an older head · 8 moves before the check starts · 9 moves while it runs · 10 moves at the close
    // 11 was checked before and never readied · 12 waits for its check while its body cannot be written · 13 lands and the conductor dies right after the close
    // 14 loses the line in its body before the check, 15 while the check runs, and it cannot be written back
    const all = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
    const owners = new Map(all.map(n => [n, { state: 'OPEN', head: n === 4 ? moved : base }]));
    const drafts = new Map(all.map(n => [n + 100, { state: 'OPEN', isDraft: true, body: n === 5 ? undefined : 'What changed.' }]));
    const closed: number[] = [], comments: [number, string][] = [], checked: number[] = [], readied: number[] = [];
    let readable = true, commentsWork = false, bodyWorks = false, lost = false, died = '';
    const ports = {
      proposalSnapshot: () => [
        ...[...drafts].filter(([, d]) => d.state === 'OPEN').map(([number, d]) => ({ number, state: 'OPEN', title: `fleet proposal for #${number - 100}`, headRefName: `fleet/proposal-${number - 100}-${base.slice(0, 12)}`,
          baseRefName: 'main', headRefOid: head, isDraft: d.isDraft, isCrossRepository: false, createdAt: '2026-12-23T00:00:00Z', body: d.body })),
        ...[...owners].filter(([, o]) => o.state === 'OPEN').map(([number, o]) => ({ number, state: 'OPEN', title: '[OP] work', headRefName: `OP/work-${number}`, baseRefName: 'main',
          headRefOid: o.head, isDraft: false, isCrossRepository: false, updatedAt: '2026-12-23T02:00:00Z' })),
      ],
      endedParents: (ids: readonly number[]) => new Map(readable ? ids.flatMap(number => {
        const state = (drafts.get(number) ?? owners.get(number))?.state;
        return state && state !== 'OPEN' ? [[number, { number, state, headRefName: number > 100 ? `fleet/proposal-${number - 100}-${base.slice(0, 12)}` : `OP/work-${number}`, isCrossRepository: false }] as const] : [];
      }) : []),
      describeProposal: (n: number, body: string) => { if ((n === 112 && !bodyWorks) || (n > 113 && lost)) return false; drafts.get(n)!.body = body; return true; },
      proposalGit: (args: string[]) => {
        const branch = args[0] === 'ls-remote' && /OP\/work-(\d+)$/u.exec(args.at(-1)!);
        if (branch) return { status: 0, stdout: `${owners.get(Number(branch[1]))!.head}\trefs/heads/OP/work-${branch[1]}\n` };
        return { status: args[0] === 'merge-base' && landing === 103 ? 1 : 0, stdout: '' };
      },
      closeProposal: (n: number) => {
        const o = owners.get(n)!;
        if (n === 10) o.head = moved;   // a push between the last read and the close
        closed.push(n); o.state = 'CLOSED';
        if (n === 13) { died = readFileSync(ledgerPath({ dir }), 'utf8'); throw new Error('the conductor dies here'); }
        return true;
      },
      reopenProposal: (n: number) => { owners.get(n)!.state = 'OPEN'; return true; },
      prComment: (n: number, body: string) => { if (!commentsWork) return false; comments.push([n, body]); return true; },
      ownerBusy: () => true, hqLaneText: () => '', sealedGreen: () => true,
      hosts: () => ['checker'], pregateStart: (n: number) => { checked.push(n); if (n === 109) owners.get(9)!.head = moved; if (n === 115 && lost) drafts.get(115)!.body = 'What changed.'; return { ok: true, detail: 'ok' }; },
      pregatePoll: () => ({ rc: 0, lastLine: JSON.stringify({ status: policy.pregate.passStatus, head }) }),
      prView: (n: number) => {
        const o = owners.get(n);
        if (o) return { state: o.state, isDraft: false, head: o.head, branch: `OP/work-${n}`, isCrossRepository: false };
        const d = drafts.get(n)!; return { state: d.state, isDraft: d.isDraft, head, title: `fleet proposal for #${n - 100}`, body: d.body, labels: [] };
      },
      prReady: (n: number) => { readied.push(n); drafts.get(n)!.isDraft = false; return true; },
    } as unknown as ConductorPorts;
    let landing = 0, minute = 0;
    const deps = () => ({ dir, policy, ports, runId: 'sim', now: new Date(Date.UTC(2026, 11, 23, 3, minute += 10)) });
    const why = () => Object.fromEntries(Object.entries(readLedger({ dir }).proposalSweep!.rows).map(([n, r]) => [n, r.why]));

    nodeHarvest(deps());
    ctx.recorder.event(CELL, { step: 'harvest', why: why() });
    assert.deepEqual(why(), { 101: 'check-queued', 102: 'check-queued', 103: 'check-queued', 104: 'owner-moved', 105: 'body-unread',
      106: 'check-queued', 107: 'check-queued', 108: 'check-queued', 109: 'check-queued', 110: 'check-queued', 111: 'check-queued', 112: 'body-not-written', 113: 'check-queued', 114: 'check-queued', 115: 'check-queued' });
    assert.equal(drafts.get(101)!.body, 'Continues #1.\n\nWhat changed.');
    assert.equal(drafts.get(106)!.body, 'Continues #6.\n\nWhat changed.', 'a draft that already waits for its check is tied to its PR too');
    owners.get(8)!.head = moved;
    // The sweep already wrote both lines once. That is not remembered as permission: every step asks the body as it is now.
    lost = true; drafts.get(114)!.body = 'What changed.';
    for (let i = 0; i < 20; i++) nodePregate(deps());
    assert.equal(checked.includes(112), false, 'no check before the body names the PR');
    assert.deepEqual([checked.includes(114), checked.includes(115)], [false, true], 'a line that was taken out stops the check, before any new sweep');
    for (let i = 0; i < 4; i++) await nodePass(deps());
    assert.deepEqual([readLedger({ dir }).pregates[115]?.state, readied.includes(115)], ['pass', false], 'a GREEN draft whose line was taken out stays a draft');
    nodeHarvest(deps()); nodePregate(deps()); await nodePass(deps());
    ctx.recorder.event(CELL, { step: 'line lost', why: why(), checked: [...checked], readied: [...readied] });
    assert.deepEqual([why()[114], why()[115], checked.includes(114), readied.some(n => n > 113)], ['body-not-written', 'body-not-written', false, false], 'the sweep cannot write it back: harvest, check and ready all stop');
    bodyWorks = true; lost = false;
    for (let i = 0; i < 30 && readied.length < 11; i++) { nodePregate(deps()); await nodePass(deps()); nodeHarvest(deps()); }
    ctx.recorder.event(CELL, { step: 'checked', checked, readied, closed });
    assert.deepEqual([[...new Set(checked)].sort(), [...readied].sort(), closed], [[101, 102, 103, 106, 107, 109, 110, 111, 112, 113, 114, 115], [101, 102, 103, 106, 107, 110, 111, 112, 113, 114, 115], []], 'a busy owner does not hold the check, and nothing is closed before the landing');

    // The three land. The owner of #2 pushed in the meantime; the repair of #3 does not contain the commits of #3.
    owners.get(2)!.head = moved;
    for (const n of [101, 102, 103, 106, 107, 110, 113]) {
      landing = n; drafts.get(n)!.state = 'MERGED';
      readable = n !== 101; nodeHarvest(deps());
      if (!readable) { assert.deepEqual(closed, [], 'an unread landing closes nothing'); readable = true; nodeHarvest(deps()); }
      if (n === 113) writeFileSync(ledgerPath({ dir }), died);   // what was on disk when it died
    }
    assert.deepEqual([closed, owners.get(10)!.state, why()[101], why()[110]], [[1, 6, 7, 10, 13], 'OPEN', 'landed-comment-failed', 'landed-comment-failed'], 'a push at the moment of the close opens the PR again');
    commentsWork = true;
    nodeHarvest(deps()); nodeHarvest(deps());
    ctx.recorder.event(CELL, { step: 'landed', why: why(), closed, comments });
    assert.deepEqual([closed, comments.map(([n]) => n).sort((a, b) => a - b)], [[1, 6, 7, 10, 13], [1, 2, 3, 6, 7, 10, 13]], 'each owner is told once, also after a comment that failed or a conductor that died');
    assert.deepEqual([...owners].filter(([, o]) => o.state === 'CLOSED').map(([n]) => n), [1, 6, 7, 13]);
    assert.deepEqual([101, 102, 103, 109, 110, 113].map(n => why()[n]), ['landed-owner-closed', 'landed-owner-moved', 'landed-owner-moved', 'owner-moved', 'landed-owner-moved', 'landed-owner-closed']);
    return { ok: true };
  },
}];
