// PR-TRIAGE-DRAFT-HARVEST sim scene (12-19 15:2x KST): 499 open drafts · the fleet opens each one with `--label elanous:keep` and the
// train-manager triage kept every such draft forever. A synthetic open-PR world (no gh · no pregate · no disk) runs through the shipped
// policy (graphs/policies/pr-aging.yaml triage.harvest) → triageRows → applyTriage with recorded effects, twice: run 1 on the world as
// opened · run 2 after the pregates it launched came back GREEN. The expected class of each PR is the kind it was built as (the oracle),
// never the kit's own verdict.
//   world: done agent drafts 3 (1 same-head GREEN · 2 no receipt with a test / scene file) · working agent drafts 2 (pushed < idle) ·
//          abandoned agent drafts 2 (idle ≥ abandoned · cell done / green) · a person-kept draft 1 (non-agent branch) · a held agent draft 1.
//   expect: ready 3 over two runs · keep 2 working · close proposal 2 (candidate · never closed) · the person's keep untouched.
//   repair off (policy without `harvest`): ready 0 — the scene is RED without the lever.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  applyTriage, applyTriageWithSmartMerge, parsePrTriagePolicy, prAgingPolicyPath, triageKpi, triageRows,
  type PrTriagePolicy, type TriageEffects, type TriagePr,
} from './index.js';

const POL = parsePrTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
const H = POL.harvest!;
const OFF: PrTriagePolicy = (({ harvest: _off, ...rest }) => rest)(POL);
const NOW = Date.parse('2026-12-19T06:20:00.000Z'); // 12-19 15:20 KST — the 499-draft reading
const HOUR = 3_600_000;
const KEEP = H.agentKeepLabels[0]!;
const AGENT = H.agentBranchPrefixes[0]!;
const GREEN = POL.greenStatuses[0]!;
const hex = (n: number) => n.toString(16).padEnd(40, '0');

type Kind = 'done-green' | 'done-fresh' | 'working' | 'abandoned' | 'person-keep' | 'held';
const ORACLE_RUN1: Record<Kind, string> = { 'done-green': 'ready', 'done-fresh': 'pregate', working: 'keep', abandoned: 'candidate', 'person-keep': 'keep', held: 'keep' };
const ORACLE_RUN2: Record<Kind, string> = { ...ORACLE_RUN1, 'done-fresh': 'ready' };

interface WorldPr { n: number; kind: Kind; pr: TriagePr }
function world(): WorldPr[] {
  const out: WorldPr[] = [];
  const add = (kind: Kind, ageH: number, o: Partial<TriagePr> = {}) => {
    const n = 60_000 + out.length;
    out.push({ n, kind, pr: {
      pr: n, head: hex(n), base: POL.readyBase, draft: true, title: `feat(sim): piece ${n} (CELL-${n})`, labels: [KEEP],
      headAt: { at: NOW - ageH * HOUR, source: 'commit' }, held: false, green: null, olderReceipt: false, redSteps: [], landRefusals: [],
      cell: { id: `CELL-${n}`, status: 'yellow' }, headRef: `${AGENT}piece-${n}`, body: 'done-when lines · raw test lines',
      files: [`src/kit/piece-${n}/index.ts`, `src/kit/piece-${n}/index.test.ts`], ...o,
    } });
  };
  add('done-green', H.idleHours + 20, { green: GREEN });
  add('done-fresh', H.idleHours + 30);
  add('done-fresh', H.idleHours + 1, { files: [`src/ux-sim/sim-world/graph/piece-scene.ts`] });
  add('working', H.idleHours / 4);
  add('working', H.idleHours / 2, { green: GREEN });
  add('abandoned', H.abandonedHours + 24, { cell: { id: 'CELL-DONE-A', status: POL.closeCellStatuses[0]! } });
  add('abandoned', H.abandonedHours + 48, { cell: { id: 'CELL-DONE-B', status: POL.closeCellStatuses.at(-1)! } });
  add('person-keep', H.idleHours + 30, { headRef: 'person/keep-me', green: GREEN });
  add('held', H.idleHours + 30, { held: true, green: GREEN });
  return out;
}

function run(prs: TriagePr[], pol: PrTriagePolicy) {
  const readied: number[] = []; const closed: number[] = []; const pregated: number[] = [];
  const fx: TriageEffects = {
    ready: pr => { readied.push(pr); return { ok: true }; },
    close: pr => { closed.push(pr); return { ok: true }; },
    launchPregate: pr => { pregated.push(pr); return { ok: true }; },
    alive: () => false,
    incidents: () => null,
  };
  const rows = triageRows(prs, pol, NOW);
  applyTriage(rows, pol, fx, {}, new Date(NOW));
  return { rows, readied, closed, pregated, cls: new Map(rows.map(r => [r.pr, r.cls])) };
}

describe('PR-TRIAGE-DRAFT-HARVEST scene', () => {
  test('policy ships the harvest block (repo policy is the oracle source)', () => {
    expect(H.idleHours).toBeLessThan(H.abandonedHours);
    expect(H.agentKeepLabels).toContain(KEEP);
    expect(POL.keepLabels).toContain(KEEP);
  });

  test('done 3 → ready 3 over two runs · working 2 kept · abandoned 2 close proposals · person keep and held untouched', () => {
    const w = world();
    const r1 = run(w.map(x => x.pr), POL);
    for (const x of w) expect(`${x.kind}:${r1.cls.get(x.n)}`).toBe(`${x.kind}:${ORACLE_RUN1[x.kind]}`);
    expect(r1.closed).toEqual([]);                                   // a close proposal is a ledger row — never a close
    const proposals = r1.rows.filter(r => r.cls === 'candidate');
    expect(proposals.length).toBe(2);
    for (const r of proposals) expect(r.why).toContain('close proposal');
    // KPI: an agent-kept GREEN draft is waiting (the count node fires the run) · a person-kept / held one is not.
    expect(triageKpi(w.map(x => x.pr), POL, NOW).green_draft_prs).toBe(1);

    // run 2: the launched pregates came back GREEN · readied PRs left draft.
    const w2 = w.map(x => ({ ...x.pr, draft: x.pr.draft && !r1.readied.includes(x.n),
      green: r1.pregated.includes(x.n) ? GREEN : x.pr.green }));
    const r2 = run(w2.filter(p => p.draft), POL);
    for (const x of w.filter(x => !r1.readied.includes(x.n))) expect(`${x.kind}:${r2.cls.get(x.n)}`).toBe(`${x.kind}:${ORACLE_RUN2[x.kind]}`);
    const readyTotal = new Set([...r1.readied, ...r2.readied]);
    expect(readyTotal.size).toBe(3);
    expect([...readyTotal].every(n => w.find(x => x.n === n)!.kind.startsWith('done'))).toBe(true);
    expect(r2.closed).toEqual([]);
  });

  test('a hold marker in the body or a RED head is never harvested', () => {
    const w = world();
    const base = w.find(x => x.kind === 'done-green')!.pr;
    const marked = { ...base, pr: 61_000, head: hex(61_000), body: `${POL.readyHold.markers[0]!.source.replace(/\\s\*/g, ' ')} — wait` };
    const red = { ...w.find(x => x.kind === 'done-fresh')!.pr, pr: 61_001, head: hex(61_001), redSteps: ['rules-and-ratchets'] };
    const r = run([marked, red], POL);
    expect(r.readied).toEqual([]);
    expect(r.pregated).toEqual([]);
  });

  test('review r1 guards: GREEN ⊕ RED · GREEN without a proof file · a held abandoned draft · a conflict never readied by smart-merge', () => {
    const w = world();
    const green = w.find(x => x.kind === 'done-green')!.pr;
    const abandoned = w.find(x => x.kind === 'abandoned')!.pr;
    const greenRed = { ...green, pr: 62_000, head: hex(62_000), redSteps: ['rules-and-ratchets'] };
    const greenNoProof = { ...green, pr: 62_001, head: hex(62_001), files: [`src/kit/piece-62001/index.ts`] };
    const heldAbandoned = { ...abandoned, pr: 62_002, head: hex(62_002), body: '[hold] owner decides' };
    const conflict = { ...green, pr: 62_003, head: hex(62_003), green: null, redSteps: [POL.incidentSignals.pregateRedStages[0]!] };
    const r = run([greenRed, greenNoProof, heldAbandoned, conflict], POL);
    expect(r.readied).toEqual([]);
    expect(r.cls.get(62_000)).toBe('wait');
    expect(r.cls.get(62_001)).toBe('keep');
    expect(r.cls.get(62_002)).toBe('keep');
    const inc = r.rows.find(x => x.pr === 62_003)!;
    expect(inc.cls).toBe('incident');
    expect(inc.readyHold).toContain('harvest');
  });

  test('smart-merge up-to-date on a harvest conflict refreshes, never readies (real applyTriageWithSmartMerge path)', async () => {
    const green = world().find(x => x.kind === 'done-green')!.pr;
    const conflict = { ...green, pr: 63_000, head: hex(63_000), green: null, redSteps: [POL.incidentSignals.pregateRedStages[0]!] };
    const rows = triageRows([conflict], POL, NOW);
    const readied: number[] = [];
    const res = await applyTriageWithSmartMerge(rows, POL, {
      ready: pr => { readied.push(pr); return { ok: true }; }, close: () => ({ ok: true }), launchPregate: () => ({ ok: true }),
      alive: () => false, incidents: () => null, smartMergeRefresh: () => ({ result: 'up-to-date' }) as never,
    }, {}, new Date(NOW));
    expect(readied).toEqual([]);
    expect(res.acts.find(a => a.pr === 63_000)?.state).toBe('refreshed');
  });

  test('an open review must on the head (reviewMust) keeps an abandoned agent draft — no close proposal', () => {
    const abandoned = world().find(x => x.kind === 'abandoned')!.pr;
    const r = run([{ ...abandoned, pr: 63_001, head: hex(63_001), reviewMust: 'review-fail on this head' }], POL);
    expect(r.cls.get(63_001)).toBe('keep');
    expect(r.rows[0]!.why).toContain('review-fail');
  });

  test('repair off (no harvest block): ready 0 · pregate 0 · every agent draft kept by its label — RED', () => {
    const w = world();
    const r = run(w.map(x => x.pr), OFF);
    expect(r.readied.length).toBe(0);
    expect(r.pregated.length).toBe(0);
    expect(r.rows.filter(x => x.cls === 'keep').length).toBe(w.length);
    expect(triageKpi(w.map(x => x.pr), OFF, NOW).green_draft_prs).toBe(0); // the KPI was blind to them — the run never fired
  });
});
