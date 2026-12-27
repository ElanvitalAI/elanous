// REPAIR-PROPOSAL-LANDS — a repair of a PR that another seat owns goes to a new draft on main. Nobody asked for its check, so it stayed a draft:
// of 400 such drafts 15 were ever taken, and on 12-23 six finished repairs added six open PRs and no landing. The draft now gets its check, is
// readied on GREEN and lands as its own PR, and the owner's PR is closed after it. The scene runs the real harvest, pregate and pass nodes.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, nodePass, nodePlace, nodePregate, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { tickLand, type PrInfo } from '../../../land-graph/land-graph.js';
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

    // U1 & C1 & E1 through shipped entry points (nodePlace -> nodeHarvest -> nodePregate -> nodePass -> tickLand -> nodeHarvest):
    // A synthetic foreign-owned PR repair finishes with a new draft on main, gets its check, leaves draft on GREEN,
    // actually lands via tickLand (not by the scene setting MERGED), and then closes the original PR (unless moved/excluded/unread).
    const shippedDir = join(ctx.universeRoot, 'shipped-repair-lands');
    try {
      const fcDir = join(shippedDir, 'fleet-conductor');
      const landRoot = join(shippedDir, 'land-train');
      const fedYaml = join(shippedDir, 'federation.yaml');
      mkdirSync(fcDir, { recursive: true });
      mkdirSync(landRoot, { recursive: true });
      writeFileSync(fedYaml, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
      writeFileSync(join(fcDir, 'execution.json'), JSON.stringify({ run: 'sim-u1', paths: { local: { 'land-repair': 'mission' }, spot: {} }, limited: {} }));
      const mkGoal = (pr: number) => ({
        id: `LAND-REPAIR-${pr}`, title: `land repair #${pr}: stale-head`, version: 'sim', kind: 'land-repair', world: 'land', priority: 'P0',
        route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: '2026-12-23T00:00:00Z', triedHosts: [],
        goal: policy.templates['land-repair']!.split('{{id}}').join(`LAND-REPAIR-${pr}`),
      });
      writeFileSync(ledgerPath({ dir: fcDir }), JSON.stringify({ goals: { 'LAND-REPAIR-201': mkGoal(201), 'LAND-REPAIR-202': mkGoal(202) }, batches: {} }));

      const u1Owners = new Map<number, { state: 'OPEN' | 'CLOSED'; head: string }>([
        [201, { state: 'OPEN', head: base }],
        [202, { state: 'OPEN', head: base }],
      ]);
      const u1Drafts = new Map<number, { state: 'OPEN' | 'MERGED'; isDraft: boolean; head: string; branch: string; title: string; base: string; body?: string }>();
      const u1Launched: Array<{ goalText: string; repairPr: number | null }> = [];
      const u1Comments: Array<[number, string]> = [];
      const u1Closed: number[] = [];
      const u1LandedByTrain: number[] = [];
      let u1MissionDone = false;
      let u1Readable = true;

      const u1Ports = {
        boards: () => [{ id: 'LAND-REPAIR-201', version: 'sim', status: 'verified' }, { id: 'LAND-REPAIR-202', version: 'sim', status: 'verified' }],
        boardList: () => [],
        boardSet: () => true,
        throughput: () => ({ ok: true }),
        brain: () => { throw new Error('unexpected brain call'); },
        mail: () => true,
        hosts: () => ['checker-1', 'checker-2'],
        preemptible: () => false,
        missionAvailable: () => ({ door: 'native', why: 'sim' }),
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => { throw new Error('repair must not take capsule path'); },
        launchMission: (_h: string, _b: string, goalText: string, _l: unknown, repairPr: number | null) => {
          u1Launched.push({ goalText, repairPr });
          return { ok: true, id: `sim-m-${repairPr}` };
        },
        readMission: (_h: string, _b: string, id?: string) => {
          if (!u1MissionDone) return { status: 'running', id };
          const pr = id?.endsWith('201') ? 201 : 202;
          const draftPr = pr + 100;
          return { status: 'done', summary: `repair proposed\nCHILD_RESULT LAND-REPAIR-${pr} pr=${draftPr} head=${head}` };
        },
        hqLaneText: () => '',
        openPrs: () => [],
        openPrsStrict: () => null,
        sealedGreen: () => true,
        ownerBusy: () => true,
        proposalSnapshot: () => [
          ...[...u1Drafts].filter(([, d]) => d.state === 'OPEN').map(([number, d]) => ({
            number, state: 'OPEN', title: d.title, headRefName: d.branch, baseRefName: d.base,
            headRefOid: d.head, isDraft: d.isDraft, isCrossRepository: false, createdAt: '2026-12-23T00:00:00Z', body: d.body,
          })),
          ...[...u1Owners].filter(([, o]) => o.state === 'OPEN').map(([number, o]) => ({
            number, state: 'OPEN', title: '[OP] work', headRefName: `OP/work-${number}`, baseRefName: 'main',
            headRefOid: o.head, isDraft: false, isCrossRepository: false, updatedAt: '2026-12-23T02:00:00Z',
          })),
        ],
        endedParents: (ids: readonly number[]) => new Map(u1Readable ? ids.flatMap(number => {
          const d = u1Drafts.get(number);
          const o = u1Owners.get(number);
          const state = d?.state ?? o?.state;
          return state && state !== 'OPEN'
            ? [[number, { number, state, headRefName: d ? d.branch : `OP/work-${number}`, isCrossRepository: false }] as const]
            : [];
        }) : []),
        describeProposal: (n: number, body: string) => { const d = u1Drafts.get(n); if (!d) return false; d.body = body; return true; },
        proposalGit: (args: string[]) => {
          const branch = args[0] === 'ls-remote' && /OP\/work-(\d+)$/u.exec(args.at(-1)!);
          if (branch) return { status: 0, stdout: `${u1Owners.get(Number(branch[1]))!.head}\trefs/heads/OP/work-${branch[1]}\n` };
          return { status: 0, stdout: '' };
        },
        closeProposal: (n: number) => { u1Closed.push(n); u1Owners.get(n)!.state = 'CLOSED'; return true; },
        reopenProposal: (n: number) => { u1Owners.get(n)!.state = 'OPEN'; return true; },
        prComment: (n: number, body: string) => { u1Comments.push([n, body]); return true; },
        pregateStart: () => ({ ok: true, detail: 'ok' }),
        pregatePoll: () => ({ rc: 0, lastLine: JSON.stringify({ status: policy.pregate.passStatus, head }) }),
        prView: (n: number) => {
          const o = u1Owners.get(n);
          if (o) return { state: o.state, isDraft: false, head: o.head, branch: `OP/work-${n}`, title: '[OP] work', labels: [], isCrossRepository: false };
          const d = u1Drafts.get(n);
          if (d) return { state: d.state, isDraft: d.isDraft, head: d.head, branch: d.branch, title: d.title, base: d.base, body: d.body, labels: [] };
          return null;
        },
        prReady: (n: number) => { const d = u1Drafts.get(n); if (!d) return false; d.isDraft = false; return true; },
      } as unknown as ConductorPorts;

      let u1Minute = 0;
      const u1Deps = () => ({ dir: fcDir, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 } }, ports: u1Ports, runId: 'sim-u1', now: new Date(Date.UTC(2026, 11, 23, 4, u1Minute += 10)) });

      // 1. U1: Place foreign-owned PR repairs via shipped nodePlace -> synthetic mission completes with draft PRs on main
      assert.equal(nodePlace(u1Deps()).outcome, 'placed');
      assert.equal(u1Launched.length, 2);
      assert.equal(u1Launched.every(m => m.goalText.includes('--draft --base main') && m.goalText.includes('Continues #')), true, 'foreign PR repair mission must instruct draft PR on main with Continues line');

      u1Drafts.set(301, { state: 'OPEN', isDraft: true, head, branch: `fleet/proposal-201-${base.slice(0, 12)}`, title: 'fleet proposal for #201', base: 'main', body: 'Continues #201.\n\nWhat changed.' });
      u1Drafts.set(302, { state: 'OPEN', isDraft: true, head, branch: `fleet/proposal-202-${base.slice(0, 12)}`, title: 'fleet proposal for #202', base: 'main', body: 'Continues #202.\n\nWhat changed.' });
      u1MissionDone = true;
      nodeHarvest(u1Deps());
      const afterU1Harvest = readLedger({ dir: fcDir });
      assert.equal(afterU1Harvest.goals['LAND-REPAIR-201']?.status, 'done');
      assert.equal(afterU1Harvest.goals['LAND-REPAIR-201']?.pr, 301);
      assert.equal(afterU1Harvest.goals['LAND-REPAIR-202']?.status, 'done');
      assert.equal(afterU1Harvest.goals['LAND-REPAIR-202']?.pr, 302);

      // 2. Sweep queues pregate for the new drafts on main -> nodePregate checks -> nodePass readies them on GREEN
      nodeHarvest(u1Deps());
      const u1Why = () => Object.fromEntries(Object.entries(readLedger({ dir: fcDir }).proposalSweep?.rows ?? {}).map(([n, r]) => [n, r.why]));
      assert.equal(u1Why()[301], 'check-queued', 'draft on main from foreign-PR repair must be queued for pregate');
      assert.equal(u1Why()[302], 'check-queued');

      for (let i = 0; i < 4; i++) nodePregate(u1Deps());
      assert.equal(readLedger({ dir: fcDir }).pregates[301]?.state, 'pass');
      assert.equal(readLedger({ dir: fcDir }).pregates[302]?.state, 'pass');

      for (let i = 0; i < 2; i++) await nodePass(u1Deps());
      assert.equal(u1Drafts.get(301)?.isDraft, false, 'GREEN repair draft on main must leave draft via nodePass');
      assert.equal(u1Drafts.get(302)?.isDraft, false);
      assert.equal(u1Drafts.get(301)?.state, 'OPEN', 'draft is not MERGED before tickLand');
      assert.deepEqual(u1Closed, [], 'original PR must not be closed before the repair draft lands');

      // 3. C1: Drive the real landing train (tickLand) — the product lands #301 and #302 without the scene setting MERGED
      const toLandPr = (n: number): PrInfo => {
        const d = u1Drafts.get(n)!;
        return { number: n, head: d.head, base: d.base, draft: d.isDraft, state: d.state, title: d.title, headRef: d.branch, author: 'fleet', files: [`src/f${n}.ts`] };
      };
      const landTick = await tickLand({
        now: () => new Date('2026-12-23T05:00:00Z'), stateRoot: landRoot, mode: 'live', slots: 2, org: { path: fedYaml },
        listPrs: async () => [...u1Drafts.keys()].filter(n => u1Drafts.get(n)!.state === 'OPEN').map(toLandPr),
        prNow: async n => u1Drafts.has(n) ? toLandPr(n) : null,
        receipt: (n, h) => {
          const row = readLedger({ dir: fcDir }).pregates[n];
          return row && (row.state === 'pass' || row.state === 'handled') && row.head === h
            ? { head: h, dir: landRoot, rawDir: landRoot, host: 'checker', focused: ['src/ux-sim/sim-world/supervisors/REPAIR-PROPOSAL-LANDS.sim.test.ts'] }
            : null;
        },
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [], reviewHold: () => null,
        land: async p => { u1Drafts.get(p.number)!.state = 'MERGED'; u1LandedByTrain.push(p.number); return { rc: 0, text: 'MERGED' }; },
        post: () => {}, record: () => {},
      });
      assert.deepEqual([...u1LandedByTrain].sort((a, b) => a - b), [301, 302], `tickLand must land the readied GREEN repair drafts (got error=${landTick.error} decisions=${JSON.stringify(landTick.decisions.map(d => ({ pr: d.pr, action: d.action, cls: d.cls, why: d.why })))})`);
      assert.deepEqual([...landTick.landed].sort((a, b) => a - b), [301, 302]);
      assert.equal(u1Drafts.get(301)?.state, 'MERGED');

      // 4. E1 + C1 close: unread state closes nothing; moved original (#202) stays OPEN with 1 landing comment; unmoved (#201) is closed
      u1Owners.get(202)!.head = moved;
      u1Readable = false;
      nodeHarvest(u1Deps());
      assert.deepEqual(u1Closed, [], 'unread state must close nothing');
      u1Readable = true;
      nodeHarvest(u1Deps());
      assert.deepEqual(u1Closed, [201], 'only the unmoved original PR is closed after tickLand merges its repair');
      assert.equal(u1Owners.get(201)?.state, 'CLOSED');
      assert.equal(u1Owners.get(202)?.state, 'OPEN', 'moved original PR must stay open');
      assert.equal(u1Why()[301], 'landed-owner-closed');
      assert.equal(u1Why()[302], 'landed-owner-moved');
      assert.equal(u1Comments.filter(([n, b]) => n === 202 && b.includes('stays open')).length, 1, 'moved original PR gets one comment');
      ctx.recorder.event(CELL, { step: 'shipped-u1-c1', landed: u1LandedByTrain, closed: u1Closed, why: u1Why() });
    } finally {
      rmSync(shippedDir, { recursive: true, force: true });
    }

    return { ok: true };
  },
}];
