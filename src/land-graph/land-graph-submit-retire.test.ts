// LAND-GRAPH-SUBMIT-RETIRE — the train lands PRs itself; the graph never submits a desk land job.
// Scenario: deskSubmitRetire=true + ready PR → tick records readiness (0 desk submits, 0 land-run jobs);
// when the train merges (prNow MERGED), the graph notices the train receipt;
// no-receipt still asks the finisher once; a refusal still sends exactly 1 card.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendLedger,
  landOne,
  readDeskOutage,
  tickLand,
  readLedger,
  type LandDeps,
  type LandDesk,
  type LandDeskJob,
  type LandDeskSubmit,
  type PrInfo,
  type Receipt,
} from './land-graph.js';
import { mkdirSync } from 'node:fs';
import { liveLandDeskDeps } from '../cli/land-graph-cli.js';

const dirs: string[] = [];
const tmp = (prefix: string): string => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const ORG = join(mkdtempSync(join(tmpdir(), 'ret-org-')), 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
const hx = (n: number, c = 'a') => `${String(n).padStart(6, '0')}${c.repeat(34)}`;
const mk = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({ number: n, head: hx(n), base: 'main', draft: false, state: 'OPEN', title: `pr ${n}`, author: 'UX', files: [`src/f${n}.ts`], headRef: `b${n}`, createdAt: '2026-12-01T01:00:00Z', ...o });
const receipt = (pr: number, head: string): Receipt => ({ dir: `/r/${pr}-${head.slice(0, 12)}-msb1`, head, host: 'msb1', focused: [`src/f${pr}.test.ts`], rawDir: '', focusedExit: 0 });


/** a fake desk that counts submits — under retire it must stay at 0 */
const fakeDesk = (onSubmit?: (s: LandDeskSubmit) => void): LandDesk => {
  let n = 0;
  return {
    submit: (s) => { n++; onSubmit?.(s); return { key: `k${n}`, reused: false, terminal: false }; },
    open: () => [],
    collect: (): LandDeskJob[] => [],
  };
};

describe('LAND-GRAPH-SUBMIT-RETIRE', () => {
  test.each([true, false])('live policy leaves a repaired head to the train (desk present: %p)', async (withDesk) => {
    const stateRoot = tmp('ret-');
    const submits: LandDeskSubmit[] = [];
    const lands: number[] = [];
    const pr = mk(47566);
    const { deskSubmitRetire } = liveLandDeskDeps(stateRoot);
    appendLedger(stateRoot, { at: '2026-12-09T04:59:00Z', mode: 'live', pr: 47566, head: hx(47566, 'b'), event: 'refused', cls: 'pregate-red', why: 'prior head failed' });
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 2, org: { path: ORG },
      deskSubmitRetire, desk: withDesk ? fakeDesk(s => submits.push(s)) : undefined,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => receipt(pr.number, pr.head), olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async () => { lands.push(pr.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: true, pid: 42 }), alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    const tick = await tickLand(deps);
    expect(submits.length).toBe(0);
    expect(lands).toEqual([]);
    expect(tick.desk?.submitted ?? 0).toBe(0);
    const rows = readLedger(stateRoot).filter(r => r.head === pr.head);
    expect(rows.map(r => [r.event, r.action])).toEqual([['decision', 'land']]);
  });

  test('retire: train merges (MERGED) → only a notice follows the train receipt', async () => {
    const stateRoot = tmp('ret-merged-');
    const pr = mk(44601);
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 2, org: { path: ORG },
      deskSubmitRetire: true, desk: fakeDesk(),
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => receipt(pr.number, pr.head), olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: true, pid: 42 }), alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    await tickLand(deps);
    appendLedger(stateRoot, { at: '2026-12-09T05:01:00Z', mode: 'live', pr: 44601, head: pr.head, event: 'landed', why: 'land-train' });
    const afterMerge: LandDeps = { ...deps, listPrs: async () => [], prNow: async () => ({ ...pr, state: 'MERGED' }) };
    await tickLand(afterMerge);
    await tickLand(afterMerge);
    expect(readLedger(stateRoot).map(r => r.event)).toEqual(['decision', 'landed', 'noticed']);
  });

  test('retire: no-receipt still asks the finisher once (1 launchPregate, 0 author cards)', async () => {
    const stateRoot = tmp('ret-norc-');
    const pr = mk(44602);
    const launched: number[] = [];
    const posts: string[] = [];
    const bad: Receipt = { ...receipt(pr.number, pr.head), red: { failed: [], failure: 'launcher-exit-before-dispatch' } };
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 2, org: { path: ORG },
      deskSubmitRetire: true, desk: fakeDesk(),
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => bad, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: (_to, body) => { posts.push(body); }, record: () => {},
      finisher: { launchPregate: p => { launched.push(p.number); return { ok: true, pid: 42 }; }, alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    const tick = await tickLand(deps);
    expect(tick.decisions[0]).toMatchObject({ pr: pr.number, action: 'wait', cls: 'no-receipt' });
    expect(launched).toEqual([pr.number]);
    expect(posts.filter(b => b.includes('pregate-red'))).toEqual([]);
  });

  test('no retire flag (legacy): the decide pass still submits the desk job', async () => {
    const stateRoot = tmp('ret-legacy-');
    const pr = mk(44603);
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 2, org: { path: ORG },
      desk: fakeDesk(),
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => receipt(pr.number, pr.head), olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: true, pid: 42 }), alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    const tick = await tickLand(deps);
    expect((tick.desk?.submitted ?? 0)).toBeGreaterThan(0);
  });

  test('retire: down desk preserves same-head GREEN readiness without submission or reservation', async () => {
    const stateRoot = tmp('ret-down-');
    const submits: LandDeskSubmit[] = [];
    const lands: number[] = [];
    const pr = mk(44610);
    const desk: LandDesk = { ...fakeDesk(s => submits.push(s)), health: () => 'desk socket offline' };
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 2, org: { path: ORG },
      deskSubmitRetire: true, desk,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => receipt(pr.number, pr.head), olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async () => { lands.push(pr.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: true, pid: 42 }), alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    const tick = await tickLand(deps);
    expect(submits).toEqual([]);
    expect(lands).toEqual([]);
    expect(tick.decisions.find(d => d.pr === pr.number)?.action).toBe('land');
    expect(readLedger(stateRoot).map(r => [r.event, r.action])).toEqual([['decision', 'land']]);
  });

  test('retire: desk backoff preserves same-head GREEN readiness without submission or reservation', async () => {
    const stateRoot = tmp('ret-backoff-');
    const submits: LandDeskSubmit[] = [];
    const lands: number[] = [];
    const pr = mk(44611);
    mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(join(stateRoot, 'land-graph', 'desk-outage.json'), JSON.stringify({
      tick: 2, streak: 3, nextTry: 10, since: '2026-12-09T04:50:00Z', incident: null, lastWhy: 'desk down', pending: [],
    }));
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 2, org: { path: ORG },
      deskSubmitRetire: true, desk: fakeDesk(s => submits.push(s)),
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => receipt(pr.number, pr.head), olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async () => { lands.push(pr.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: true, pid: 42 }), alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    const tick = await tickLand(deps);
    expect(submits).toEqual([]);
    expect(lands).toEqual([]);
    expect(tick.decisions.find(d => d.pr === pr.number)?.action).toBe('land');
    expect(readLedger(stateRoot).map(r => [r.event, r.action])).toEqual([['decision', 'land']]);
  });

  test('retire: full desk slots from another PR preserve same-head GREEN readiness without submission or reservation', async () => {
    const stateRoot = tmp('ret-slots-');
    const submits: LandDeskSubmit[] = [];
    const lands: number[] = [];
    const busy = mk(44612, { files: ['src/busy.ts'] });
    const ready = mk(44613, { files: ['src/ready.ts'] });
    const desk: LandDesk = {
      ...fakeDesk(s => submits.push(s)),
      open: () => [{ key: 'k-busy', pr: busy.number, head: busy.head }],
    };
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 1, org: { path: ORG },
      deskSubmitRetire: true, desk,
      listPrs: async () => [busy, ready], prNow: async n => (n === busy.number ? busy : ready),
      receipt: n => receipt(n, (n === busy.number ? busy : ready).head), olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async p => { lands.push(p.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: true, pid: 42 }), alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    const tick = await tickLand(deps);
    expect(submits).toEqual([]);
    expect(lands).toEqual([]);
    expect(tick.decisions.find(d => d.pr === busy.number)?.action).toBe('wait');
    expect(tick.decisions.find(d => d.pr === ready.number)?.action).toBe('land');
    expect(readLedger(stateRoot).filter(r => r.pr === ready.number).map(r => [r.event, r.action])).toEqual([['decision', 'land']]);
  });

  test('retire: releases legacy outage.pending and orphan landing without resubmitting or duplicating release rows', async () => {
    const stateRoot = tmp('ret-orphan-');
    const submits: LandDeskSubmit[] = [];
    const lands: number[] = [];
    const pendingPr = mk(44614, { files: ['src/p14.ts'] });
    const orphanPr = mk(44615, { files: ['src/p15.ts'] });
    const activeDeskPr = mk(44616, { files: ['src/p16.ts'] });
    const boardedPr = mk(44617, { files: ['src/p17.ts'] });
    const prs = [pendingPr, orphanPr, activeDeskPr, boardedPr];
    const byNo = new Map(prs.map(p => [p.number, p]));

    appendLedger(stateRoot, { at: '2026-12-09T04:50:00Z', mode: 'live', pr: pendingPr.number, head: pendingPr.head, event: 'landing', why: 'pre-retire' });
    appendLedger(stateRoot, { at: '2026-12-09T04:50:00Z', mode: 'live', pr: orphanPr.number, head: orphanPr.head, event: 'landing', why: 'attempt 1' });
    appendLedger(stateRoot, { at: '2026-12-09T04:51:00Z', mode: 'live', pr: orphanPr.number, head: orphanPr.head, event: 'refused', cls: 'land-error', why: 'transient' });
    appendLedger(stateRoot, { at: '2026-12-09T04:52:00Z', mode: 'live', pr: orphanPr.number, head: orphanPr.head, event: 'landing', why: 'attempt 2' });
    appendLedger(stateRoot, { at: '2026-12-09T04:52:00Z', mode: 'live', pr: activeDeskPr.number, head: activeDeskPr.head, event: 'landing', why: 'active desk' });
    writeFileSync(join(stateRoot, 'land-graph', 'desk-outage.json'), JSON.stringify({
      tick: 2, streak: 1, nextTry: 1, since: '2026-12-09T04:50:00Z', incident: null, lastWhy: 'desk down',
      pending: [{ pr: pendingPr.number, head: pendingPr.head, n: 1, why: 'pre-retire', ctx: 'c', tscAttempt: 0, ratchetAttempt: 0, fails: 1 }],
    }));
    writeFileSync(join(stateRoot, 'land-graph', 'train.jsonl'), JSON.stringify({ event: 'train.take', prs: [boardedPr.number] }) + '\n');

    const desk: LandDesk = {
      ...fakeDesk(s => submits.push(s)),
      open: () => [{ key: 'k-active', pr: activeDeskPr.number, head: activeDeskPr.head }],
    };
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 4, org: { path: ORG },
      deskSubmitRetire: true, desk,
      listPrs: async () => prs, prNow: async n => byNo.get(n) ?? null,
      receipt: n => receipt(n, byNo.get(n)!.head), olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async p => { lands.push(p.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: true, pid: 42 }), alive: () => false, refresh: () => ({ result: 'error' }) },
    };

    const first = await tickLand(deps);
    expect(submits).toEqual([]);
    expect(lands).toEqual([]);
    expect(readDeskOutage(stateRoot).pending).toEqual([]);
    expect(first.decisions.find(d => d.pr === pendingPr.number)?.action).toBe('land');
    expect(first.decisions.find(d => d.pr === orphanPr.number)?.action).toBe('land');
    expect(first.decisions.find(d => d.pr === activeDeskPr.number)?.action).toBe('wait');
    expect(first.decisions.find(d => d.pr === boardedPr.number)?.action).toBe('wait');
    const released1 = readLedger(stateRoot).filter(r => r.event === 'landing-claim-released');
    expect(released1.map(r => [r.pr, r.reservation]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
      [pendingPr.number, 1],
      [orphanPr.number, 2],
    ]);

    await tickLand({ ...deps, now: () => new Date('2026-12-09T05:02:00Z') });
    const released2 = readLedger(stateRoot).filter(r => r.event === 'landing-claim-released');
    expect(released2.length).toBe(2);
  });

  test('landing-claim-released matching reservation unblocks readiness and finisher while mismatched reservation stays in-flight', async () => {
    const stateRoot = tmp('ret-released-');
    const readyPr = mk(44618, { files: ['src/p18.ts'] });
    const wrongOrdPr = mk(44619, { files: ['src/p19.ts'] });
    const finisherPr = mk(44620, { files: ['src/p20.ts'] });
    const prs = [readyPr, wrongOrdPr, finisherPr];
    const byNo = new Map(prs.map(p => [p.number, p]));

    // readyPr: reservation #2 released by train
    appendLedger(stateRoot, { at: '2026-12-09T04:50:00Z', mode: 'live', pr: readyPr.number, head: readyPr.head, event: 'landing', why: 'r1' });
    appendLedger(stateRoot, { at: '2026-12-09T04:51:00Z', mode: 'live', pr: readyPr.number, head: readyPr.head, event: 'landing', why: 'r2' });
    appendLedger(stateRoot, { at: '2026-12-09T04:52:00Z', mode: 'live', pr: readyPr.number, head: readyPr.head, event: 'landing-claim-released', reservation: 2, why: 'train released' });

    // wrongOrdPr: reservation #2 open, only #1 released (with an active desk job so retire does not auto-release #2)
    appendLedger(stateRoot, { at: '2026-12-09T04:50:00Z', mode: 'live', pr: wrongOrdPr.number, head: wrongOrdPr.head, event: 'landing', why: 'r1' });
    appendLedger(stateRoot, { at: '2026-12-09T04:51:00Z', mode: 'live', pr: wrongOrdPr.number, head: wrongOrdPr.head, event: 'landing', why: 'r2' });
    appendLedger(stateRoot, { at: '2026-12-09T04:52:00Z', mode: 'live', pr: wrongOrdPr.number, head: wrongOrdPr.head, event: 'landing-claim-released', reservation: 1, why: 'older reservation' });

    // finisherPr: reservation #1 released, no receipt → finisherDesk should accept it
    appendLedger(stateRoot, { at: '2026-12-09T04:50:00Z', mode: 'live', pr: finisherPr.number, head: finisherPr.head, event: 'landing', why: 'r1' });
    appendLedger(stateRoot, { at: '2026-12-09T04:52:00Z', mode: 'live', pr: finisherPr.number, head: finisherPr.head, event: 'landing-claim-released', reservation: 1, why: 'train released' });

    const submittedFinisher: number[] = [];
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 4, org: { path: ORG },
      deskSubmitRetire: true,
      desk: fakeDesk(),
      finisherDesk: {
        open: () => [],
        collect: () => [],
        submit: cands => { submittedFinisher.push(...cands.map(c => c.pr.number)); return 'fin-1'; },
      },
      listPrs: async () => prs, prNow: async n => byNo.get(n) ?? null,
      receipt: n => (n === finisherPr.number ? null : receipt(n, byNo.get(n)!.head)),
      olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: true, pid: 42 }), alive: () => false, refresh: () => ({ result: 'error' }) },
    };

    // Note: without retire, wrongOrdPr's #2 is still unresolved because only reservation 1 was released.
    const tickNoDesk = await tickLand({
      ...deps,
      desk: undefined,
      deskSubmitRetire: undefined,
    });
    expect(tickNoDesk.decisions.find(d => d.pr === readyPr.number)?.action).toBe('land');
    expect(tickNoDesk.decisions.find(d => d.pr === wrongOrdPr.number)?.action).toBe('wait');
    expect(submittedFinisher).toContain(finisherPr.number);
  });

  test('land-one refuses a released reservation but accepts a newer claim on the same green head', async () => {
    const stateRoot = tmp('ret-late-worker-');
    const pr = mk(47566);
    const row = { at: '2026-12-09T05:00:00Z', mode: 'live' as const, pr: pr.number, head: pr.head };
    const lands: number[] = [];
    const run = () => landOne({
      stateRoot, mode: 'live', receipt, prNow: async () => pr,
      land: async p => { lands.push(p.number); return { rc: 0, text: '' }; },
    }, pr.number, pr.head, { why: 'delayed desk worker' });

    appendLedger(stateRoot, { ...row, event: 'landing' });
    appendLedger(stateRoot, { ...row, event: 'landing-claim-released', reservation: 1 });
    expect((await run()).rc).toBe(97);
    expect(lands).toEqual([]);

    appendLedger(stateRoot, { ...row, event: 'landing' });
    appendLedger(stateRoot, { ...row, event: 'landing-claim-released', reservation: 1 });
    expect((await run()).rc).toBe(0);
    expect(lands).toEqual([47566]);
  });

  test('retire: preserves active reservations when desk.open() fails so train and desk cannot land concurrently', async () => {
    const stateRoot = tmp('ret-open-fail-');
    const submits: LandDeskSubmit[] = [];
    const lands: number[] = [];
    const activeDeskPr = mk(44621, { files: ['src/p21.ts'] });
    const pendingPr = mk(44622, { files: ['src/p22.ts'] });
    const prs = [activeDeskPr, pendingPr];
    const byNo = new Map(prs.map(p => [p.number, p]));

    appendLedger(stateRoot, { at: '2026-12-09T04:50:00Z', mode: 'live', pr: activeDeskPr.number, head: activeDeskPr.head, event: 'landing', why: 'active desk job' });
    appendLedger(stateRoot, { at: '2026-12-09T04:50:00Z', mode: 'live', pr: pendingPr.number, head: pendingPr.head, event: 'landing', why: 'pending outage' });
    writeFileSync(join(stateRoot, 'land-graph', 'desk-outage.json'), JSON.stringify({
      tick: 2, streak: 1, nextTry: 1, since: '2026-12-09T04:50:00Z', incident: null, lastWhy: 'desk down',
      pending: [{ pr: pendingPr.number, head: pendingPr.head, n: 1, why: 'pending outage', ctx: 'c', tscAttempt: 0, ratchetAttempt: 0, fails: 1 }],
    }));

    let openShouldFail = true;
    const desk: LandDesk = {
      ...fakeDesk(s => submits.push(s)),
      open: () => {
        if (openShouldFail) throw new Error('desk.open() lookup failed');
        return [{ key: 'k-active', pr: activeDeskPr.number, head: activeDeskPr.head }];
      },
    };
    const deps: LandDeps = {
      now: () => new Date('2026-12-09T05:00:00Z'), stateRoot, mode: 'live', slots: 4, org: { path: ORG },
      deskSubmitRetire: true, desk,
      listPrs: async () => prs, prNow: async n => byNo.get(n) ?? null,
      receipt: n => receipt(n, byNo.get(n)!.head), olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async p => { lands.push(p.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: true, pid: 42 }), alive: () => false, refresh: () => ({ result: 'error' }) },
    };

    const failTick = await tickLand(deps);
    expect(submits).toEqual([]);
    expect(lands).toEqual([]);
    expect(readLedger(stateRoot).filter(r => r.event === 'landing-claim-released')).toEqual([]);
    expect(readDeskOutage(stateRoot).pending.map(p => p.pr)).toEqual([pendingPr.number]);
    expect(failTick.decisions.find(d => d.pr === activeDeskPr.number)).toMatchObject({ action: 'wait', why: 'land in flight' });
    expect(failTick.decisions.find(d => d.pr === pendingPr.number)).toMatchObject({ action: 'wait', why: 'land in flight' });

    openShouldFail = false;
    const recoverTick = await tickLand({ ...deps, now: () => new Date('2026-12-09T05:02:00Z') });
    expect(readDeskOutage(stateRoot).pending).toEqual([]);
    expect(readLedger(stateRoot).filter(r => r.event === 'landing-claim-released').map(r => [r.pr, r.reservation])).toEqual([[pendingPr.number, 1]]);
    expect(recoverTick.decisions.find(d => d.pr === activeDeskPr.number)).toMatchObject({ action: 'wait', why: 'land in flight' });
    expect(recoverTick.decisions.find(d => d.pr === pendingPr.number)?.action).toBe('land');
  });
});
