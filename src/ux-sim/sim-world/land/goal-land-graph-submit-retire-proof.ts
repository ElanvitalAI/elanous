// LAND-GRAPH-SUBMIT-RETIRE-1 — real land-graph ticks, fake desk, literal assertions.
// Product code is not changed. A gap that the real tick cannot show fails the scene.
//
// Ready PR: graph records ready and submits no desk land-run; the train is the only lander;
// after the train merges, the graph only notices. No-receipt still asks the finisher once.
// A refused PR still gets exactly one card. After the train lands, the post-land security
// queue stays open and ages.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  readLedger,
  tickLand,
  type LandDeps,
  type LandDesk,
  type LandDeskJob,
  type LandDeskSubmit,
  type PrInfo,
  type Receipt,
} from '../../../land-graph/land-graph.js';
import { readSecurityFuQueue } from '../../../land-graph/post-land-security-fu.js';
import type { SimWorldScenario } from '../types.js';

const hx = (n: number): string => `${String(n).padStart(6, '0')}${'a'.repeat(34)}`;
const prOf = (n: number, files: string[]): PrInfo => ({
  number: n,
  head: hx(n),
  base: 'main',
  draft: false,
  state: 'OPEN',
  title: `pr ${n}`,
  author: 'UX',
  files,
  headRef: `b${n}`,
  createdAt: '2026-12-01T01:00:00Z',
});
const green = (pr: PrInfo): Receipt => ({
  dir: `/r/${pr.number}-${pr.head.slice(0, 12)}-msb1`,
  head: pr.head,
  host: 'msb1',
  focused: [`src/f${pr.number}.test.ts`],
  rawDir: '',
  focusedExit: 0,
});

/** Counts desk submits. Under retire a land-run submit is a product gap. */
function countingDesk(submits: LandDeskSubmit[]): LandDesk {
  let n = 0;
  return {
    submit: (s) => { n += 1; submits.push(s); return { key: `k${n}`, reused: false, terminal: false }; },
    open: () => [],
    collect: (): LandDeskJob[] => [],
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-GRAPH-SUBMIT-RETIRE-PROOF',
  title: 'Real land-graph ticks preserve support workflows while only the train lands',
  async run(ctx) {
    const root = ctx.universeRoot;
    const stateRoot = join(root, 'state');
    const orgPath = join(root, 'federation.yaml');
    mkdirSync(stateRoot, { recursive: true });
    writeFileSync(orgPath, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');

    const ready = prOf(44701, ['src/auth/token.ts']);
    const noReceipt = prOf(44702, ['src/f44702.ts']);
    const refused = prOf(44703, ['src/f44703.ts']);
    const byNumber = new Map<number, PrInfo>([
      [ready.number, ready],
      [noReceipt.number, noReceipt],
      [refused.number, refused],
    ]);
    const submits: LandDeskSubmit[] = [];
    const lands: number[] = [];
    const launched: number[] = [];
    const posts: Array<{ to: string; body: string }> = [];
    const trainLanded: number[] = [];
    const refusedReceipt: Receipt = {
      ...green(refused),
      red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }], failure: 'rules-and-ratchets' },
    };

    const base = (now: string): LandDeps => ({
      now: () => new Date(now),
      stateRoot,
      mode: 'live',
      slots: 3,
      org: { path: orgPath },
      deskSubmitRetire: true,
      desk: countingDesk(submits),
      listPrs: async () => [...byNumber.values()],
      prNow: async (n) => byNumber.get(n) ?? null,
      receipt: (pr) => {
        if (pr === noReceipt.number) return null;
        if (pr === refused.number) return refusedReceipt;
        return green(ready);
      },
      olderReceiptHead: () => null,
      focused: () => ({ pass: 9, fail: 0 }),
      security: (pr) => (pr === ready.number ? ['auth:src/auth/token.ts'] : []),
      securityReview: () => ({ advisory: true, why: 'security-review advisory', receiptLine: 'security-review advisory' }),
      postLandPolicy: { scope: 'security-4', readbackMaxH: 24, cc: 'TC', receiptLine: 'security-review advisory' },
      postLandWindow: () => true,
      postLandReview: () => 'sim-review-44701',
      land: async (pr) => { lands.push(pr.number); return { rc: 0, text: '' }; },
      post: (to, body) => { posts.push({ to, body }); },
      record: () => {},
      finisher: {
        launchPregate: (p) => { launched.push(p.number); return { ok: true, pid: 42 }; },
        alive: () => false,
        refresh: () => ({ result: 'error' }),
      },
    });

    const first = await tickLand(base('2026-12-09T05:00:00Z'));
    const rows1 = readLedger(stateRoot);
    // Retire keeps the ready decision and the landing reservation, then writes the wait and submits nothing.
    const readyKept = first.decisions.some((d) => d.pr === ready.number && d.action === 'land')
      && rows1.some((r) => r.pr === ready.number && r.event === 'decision' && r.action === 'wait' && String(r.why).includes('submit retired'));
    const noDeskLand = submits.length === 0
      && lands.length === 0
      && (first.desk?.submitted ?? 0) === 0
      && !rows1.some((r) => r.event === 'landed');
    const finisherOnce = launched.filter((n) => n === noReceipt.number).length === 1
      && first.decisions.some((d) => d.pr === noReceipt.number && d.action === 'wait' && d.cls === 'no-receipt')
      && posts.filter((p) => p.to === noReceipt.author && p.body.includes(`[land-graph · pregate-red] #${noReceipt.number}`)).length === 0;
    const authorCards = posts.filter((p) => p.to === refused.author && p.body.includes(`[land-graph · pregate-red] #${refused.number}`));
    const oneRefusal = authorCards.length === 1
      && rows1.filter((r) => r.pr === refused.number && r.event === 'card').length === 1
      && first.decisions.some((d) => d.pr === refused.number && d.action === 'refuse' && d.cls === 'pregate-red');

    ctx.recorder.event('retire-tick', {
      readyKept,
      noDeskLand,
      submits: submits.length,
      lands,
      launched,
      finisherOnce,
      oneRefusal,
      decisions: first.decisions.map((d) => ({ pr: d.pr, action: d.action, cls: d.cls })),
    });
    if (!readyKept || !noDeskLand || !finisherOnce || !oneRefusal) {
      return {
        ok: false,
        reason: 'product-gap: retire tick did not keep desk idle while retaining finisher and one refusal card',
        diff: JSON.stringify({ readyKept, noDeskLand, finisherOnce, oneRefusal, submits: submits.length, launched, posts, decisions: first.decisions }),
      };
    }

    // The train lands the ready PR. The graph only observes the merge.
    trainLanded.push(ready.number);
    byNumber.set(ready.number, { ...ready, state: 'MERGED' });
    const second = await tickLand(base('2026-12-09T05:10:00Z'));
    const rows2 = readLedger(stateRoot);
    const noticed = rows2.some((r) => r.pr === ready.number && r.event === 'landed' && String(r.why).includes('security-review advisory'))
      && trainLanded.includes(ready.number)
      && !lands.includes(ready.number)
      && !rows2.some((r) => r.pr === ready.number && r.event === 'refused' && String(r.why).includes('reservation without a desk job'));

    ctx.recorder.event('train-merge', {
      noticed,
      trainLanded,
      graphLands: lands,
      second: second.decisions.map((d) => ({ pr: d.pr, action: d.action, cls: d.cls })),
    });
    if (!noticed) {
      return {
        ok: false,
        reason: 'product-gap: graph did not only notice the train merge',
        diff: JSON.stringify({ trainLanded, lands, events: rows2.filter((r) => r.pr === ready.number).map((r) => r.event) }),
      };
    }

    // Post-land security queue stays open, then ages on a later tick.
    const queue = readSecurityFuQueue(stateRoot);
    const open = queue.filter((row) => row.pr === ready.number && row.state === 'open');
    if (open.length === 0) {
      return {
        ok: false,
        reason: 'product-gap: post-land security queue did not stay open after the train landed',
        diff: JSON.stringify(queue),
      };
    }
    const agedAt = new Date(new Date(open[0]!.at).getTime() + 26 * 3_600_000).toISOString();
    await tickLand(base(agedAt));
    const rows3 = readLedger(stateRoot);
    const aged = rows3.some((r) => r.pr === ready.number && (r.event === 'aging' || r.event === 'post-land-reviewed') && /overdue|aging|age/i.test(String(r.why ?? r.event)));
    const stillOpen = readSecurityFuQueue(stateRoot).some((row) => row.pr === ready.number && row.state === 'open');
    ctx.recorder.event('security-queue-age', { open: open.length, aged, stillOpen, agedAt });
    if (!aged || !stillOpen) {
      return {
        ok: false,
        reason: 'product-gap: post-land security queue did not age while staying open',
        diff: JSON.stringify({ aged, stillOpen, events: rows3.filter((r) => r.pr === ready.number).map((r) => ({ event: r.event, why: r.why })) }),
      };
    }
    return { ok: true };
  },
}];
