// PR-INVENTORY-KPI — the «PR 재고» stage (A = RUN-DOCTOR · R = DSP ⊕ PR triage · LEAD-CONSOLIDATE-9).
// Fake device = the triage's outer boundaries only: an open-PR list (200 PRs · 3 drafts with a 30h-old head · 2 PRs RED on the same
// head 5h ago, no commit since), head commit times, PREGATE-RED receipt folders written into this universe (mtimes set), a review
// reader. Real code = the triage count node (land-graph-cli triageCountOnce → triageInputs → kit/pr-aging/inventory → pr-triage.json)
// ⊕ the triage run node (triageRunOnce · GitHub close door succeeding) ⊕ the situation / `eln fed kpi` reader (readInventoryMeasures ·
// prInventoryLine) ⊕ the real pr-aging.yaml `inventory:` ⊕ the real liaison-map KPI tree ⊕ the existing breach door (kit/kpi-drop
// whyAddressee) ⊕ the existing unmeasured door (kit/elan-ledger unmeasuredRx). Expectations are literals.
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageCellsFrom, triageCountOnce, triageRunOnce } from '../../../cli/land-graph-cli.js';
import { inventoryMeasures, NO_INVENTORY, parsePrInventoryPolicy, prInventory, prInventoryLine, readInventoryMeasures, type InventoryPr } from '../../../kit/pr-aging/inventory.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import { LIAISON_MAP_PATH, parseLiaisonMap, type Situation } from '../../../kit/liaison/index.js';
import { whyAddressee } from '../../../kit/kpi-drop/why.js';
import { loadElanLedgerPolicy, unmeasuredRx } from '../../../kit/elan-ledger/index.js';
import type { PrInfo, Receipt } from '../../../land-graph/land-graph.js';
import { organId } from '../../../loop-agent/organ-id.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR_LEAD = organId('PR-LEAD'); // PR-LEAD is an alias; the kpi tree and Rx carry the canonical owner (LEAD-CONSOLIDATE-9)
const NOW = Date.parse('2026-12-19T06:00:00Z');
const H = 3_600_000; // not-policy: unit conversion
const ago = (h: number): number => NOW - h * H;
const RECEIPT_HOST = 'host-a'; // synthetic receipt host (resource-facts-literals: never a real host name)
const sha = (pr: number, salt = 'a'): string => `${salt}${String(pr).padStart(5, '0')}`.padEnd(40, '0');

/** 200 open PRs: PR i was created i hours ago (p90 nearest rank = 180h) · drafts 1–3 head 30h old (stale) · drafts 4–5 head 2h old ·
 *  10 · 11 RED on this head 5h ago (head 6h old · untouched) · 12 RED on this head 1h ago · 13 review FAIL on a 2h-old head ·
 *  15 RED only carried from an older head (a new commit since — not counted) · every other PR fresh (head 1h) with no verdict. */
const headAgeH = (pr: number): number => (pr <= 3 ? 30 : pr <= 5 ? 2 : pr === 10 || pr === 11 ? 6 : pr === 12 ? 3 : pr === 13 ? 2 : pr === 15 ? 8 : 1);
const prInfo = (pr: number): PrInfo => ({ number: pr, head: sha(pr), base: 'main', draft: pr <= 5, state: 'OPEN', title: `PR ${pr}`, author: 'HAND-1',
  files: [`src/f${pr}.ts`], createdAt: new Date(ago(pr)).toISOString() });

function putRed(seatRoot: string, pr: number, head: string, ageH: number): void {
  const dir = join(pregateLaneDir('PREGATE-RED', seatRoot), `${pr}-${head.slice(0, 12)}-${RECEIPT_HOST}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'receipt.json');
  writeFileSync(file, JSON.stringify({ pr, head, host: RECEIPT_HOST, status: 'RED', failure: 'changed-tsc', steps: [{ name: 'changed-tsc', exit: 1 }] }));
  utimesSync(file, new Date(ago(ageH)), new Date(ago(ageH)));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PR-INVENTORY-KPI',
    title: 'PR inventory stage — open PRs, age p90, stale drafts and RED/FAIL left untouched are measured for RUN-DOCTOR, null when unmeasured',
    async run(ctx) {
      const pol = parsePrInventoryPolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
      if (JSON.stringify(pol) !== JSON.stringify({ draftStaleHours: 24, untouchedAfterFailHours: 4, agePercentile: 90, maxAgeMin: 180, passedWaitingHours: 1 })) return simWorldFailure(`pr-aging.yaml inventory ${JSON.stringify(pol)}`);
      const triagePol = livePrTriagePolicy();
      if (!triagePol) return simWorldFailure('pr-aging.yaml triage unreadable');

      // U1 — the real triage count node over the fake boundaries → pr-triage.json inventory
      const seatRoot = join(ctx.universeRoot, 'seat'); const stateRoot = join(ctx.universeRoot, 'state');
      putRed(seatRoot, 10, sha(10), 5); putRed(seatRoot, 11, sha(11), 5); putRed(seatRoot, 12, sha(12), 1);
      putRed(seatRoot, 15, sha(15, 'b'), 20); // an older head of 15 — the current head never got its own RED
      const prs = Array.from({ length: 200 }, (_, k) => prInfo(k + 1));
      const carried = (pr: number, head: string): Receipt | null => (pr === 15
        ? { dir: 'carried', head, host: RECEIPT_HOST, focused: [], rawDir: '', reusedFrom: sha(15, 'b'), red: { failed: [{ name: 'changed-tsc', exit: 1 }] } } : null);
      const { inventory: inv } = await triageCountOnce(
        { stateRoot, now: () => new Date(NOW), listPrs: async () => prs, headTimes: () => new Map(prs.map(p => [p.head, ago(headAgeH(p.number))] as const)), receipt: carried },
        triagePol,
        { seatRoot, cellOf: triageCellsFrom(null), reviewMust: () => null, reviewFail: p => p.number === 13 },
      );
      if (!inv) return simWorldFailure('triage count wrote no inventory');
      ctx.recorder.event('pr-inventory:kpi', { open: inv.open_pr_inventory, p90: inv.pr_age_p90_h, stale: inv.draft_stale_24h, untouched: inv.red_fail_untouched_4h, unknown: inv.unknown });
      const got = [inv.open_pr_inventory, inv.pr_age_p90_h, inv.draft_stale_24h, inv.red_fail_untouched_4h];
      if (JSON.stringify(got) !== JSON.stringify([200, 180, 3, 2])) return simWorldFailure(`inventory ${JSON.stringify(got)} != [200,180,3,2]`);
      if (JSON.stringify(inv.staleDrafts) !== '[1,2,3]' || JSON.stringify(inv.untouchedAfterFail) !== '[10,11]') return simWorldFailure(`lists ${JSON.stringify([inv.staleDrafts, inv.untouchedAfterFail])}`);

      // U2 — the file the count wrote → situation measures and the `eln fed kpi` line · stale / future / absent file → null each
      const file = join(stateRoot, 'land-graph', 'pr-triage.json');
      const m = readInventoryMeasures(file, NOW, pol);
      if (JSON.stringify(m) !== JSON.stringify({ openPrInventory: 200, prAgeP90H: 180, draftStale24h: 3, redFailUntouched4h: 2, passedWaiting1h: 0 })) return simWorldFailure(`measures ${JSON.stringify(m)}`);
      const line = prInventoryLine(m, { openPrInventory: '≤150', prAgeP90H: '≤24', draftStale24h: '≤0', redFailUntouched4h: '≤0' });
      if (line !== 'PR 재고 (PR-LEAD): 열린 200/≤150 · 나이 p90 180h/≤24 · 24h 묵은 draft 3/≤0 · RED/FAIL 4h 방치 2/≤0 · 통과 뒤 1h 대기 0') return simWorldFailure(`fed kpi line ${line}`);
      const skew = (pol.maxAgeMin + 1) * 60_000; // not-policy: unit conversion
      if (JSON.stringify(readInventoryMeasures(file, NOW + skew, pol)) !== JSON.stringify(NO_INVENTORY)) return simWorldFailure('a stale triage file still measured');
      if (JSON.stringify(readInventoryMeasures(file, NOW - skew, pol)) !== JSON.stringify(NO_INVENTORY)) return simWorldFailure('a future-dated triage file still measured');
      if (JSON.stringify(readInventoryMeasures(join(stateRoot, 'land-graph', 'absent.json'), NOW, pol)) !== JSON.stringify(NO_INVENTORY)) return simWorldFailure('no triage file still measured');
      if (JSON.stringify(inventoryMeasures(JSON.parse(readFileSync(file, 'utf8')).inventory, null, NOW)) !== JSON.stringify(NO_INVENTORY)) return simWorldFailure('an unreadable policy still measured');

      // U3 — the real triage run node (triageRunOnce → triageFleetStep) with the GitHub close door succeeding: PRs 16 · 17 (head 240h ·
      // not absorbed · green cells) close as stale · 37 · 38 (head 60h) stay — the run's inventory drops the closed two (= triageKpi's minus)
      const runRoot = join(ctx.universeRoot, 'run'); const runHome = join(runRoot, 'land-graph');
      mkdirSync(runHome, { recursive: true });
      const queue = join(runHome, 'hq-lane.queue');
      for (const suffix of ['', '.lk', '.lock']) writeFileSync(queue + suffix, '');
      const fleetKit = await import('../../../kit/pr-aging/fleet-triage.js');
      const agentAuthor = fleetKit.parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8')).agentAuthors[0]!; // an agent-written PR (the fleet closes only those)
      const runPrs: PrInfo[] = [16, 17, 37, 38].map(n => ({ number: n, head: sha(n, 'c'), base: 'main', state: 'OPEN', draft: n % 2 === 1, title: `Change ${n}`, body: '',
        files: [`src/run-${n}.ts`], headRef: `fleet/change-${n}`, author: agentAuthor, labels: [], createdAt: new Date(ago(n <= 17 ? 240 : 60)).toISOString() }));
      const runTimes = new Map(runPrs.map(p => [p.head, ago(p.number <= 17 ? 240 : 60)] as const));
      const facts = fleetKit.parseFleetFacts(runPrs.map(p => ['F', p.number, p.head, sha(0, 'c'), 1, p.head, 0, 0, 0].join('\t')).join('\n'));
      const closed: number[] = [];
      const ran = await triageRunOnce({ stateRoot: runRoot, listPrs: async () => runPrs, headTimes: () => runTimes }, triagePol, new Date(NOW),
        { force: true, enabled: true, started: Date.now() },
        () => ({ ready: () => ({ ok: true }), alive: () => false, incidents: rows => ({ opened: [], open: rows.length }), notifySuperseded: () => ({ ok: true }),
          close(n) { closed.push(n); return { ok: true }; } }),
        { queue, facts, board: [], decide: () => ({ choice: 'keep', rationale: 'fixture', confidence: 1 }) },
        { seatRoot: runRoot, cellOf: p => p.number === 16 || p.number === 17 ? { id: `CELL-${p.number}`, status: 'green' } : null, reviewMust: () => null, reviewFail: () => false });
      const written = JSON.parse(readFileSync(join(runHome, 'pr-triage.json'), 'utf8')) as { phase: string; kpi: { open_prs: number }; inventory: { open_pr_inventory: number; draft_stale_24h: number } };
      ctx.recorder.event('pr-inventory:run', { closed, open: written.inventory.open_pr_inventory, kpiOpen: written.kpi.open_prs });
      if (closed.join() !== '16,17' || written.phase !== 'run') return simWorldFailure(`run closed ${closed.join()} (${written.phase})`);
      if (written.inventory.open_pr_inventory !== 2 || written.kpi.open_prs !== 2 || written.inventory.draft_stale_24h !== 1 || ran.inventory?.open_pr_inventory !== 2)
        return simWorldFailure(`run inventory ${JSON.stringify(written.inventory)} · kpi open ${written.kpi.open_prs}`);

      // E1 — any unknown fact among a number's PRs → that number null (never a partial count) · an unreadable review gate → null ·
      // an empty open set is a real 0
      const known: InventoryPr = { pr: 1, draft: true, headAt: { at: ago(30), source: 'commit' }, redSteps: [], createdAt: ago(10) };
      const partial = prInventory([known, { pr: 2, draft: true, headAt: null, redSteps: ['focused'], sameHeadRed: true, redAt: null, createdAt: null }], pol, NOW);
      if (JSON.stringify([partial.open_pr_inventory, partial.pr_age_p90_h, partial.draft_stale_24h, partial.red_fail_untouched_4h]) !== '[2,null,null,null]') return simWorldFailure(`partial ${JSON.stringify(partial)}`);
      const gateDown = prInventory([known, { ...known, pr: 2, reviewFail: null }], pol, NOW);
      if (gateDown.red_fail_untouched_4h !== null || gateDown.draft_stale_24h !== 2) return simWorldFailure(`review gate down ${JSON.stringify(gateDown)}`);
      const none = prInventory([], pol, NOW);
      if (JSON.stringify([none.open_pr_inventory, none.pr_age_p90_h, none.draft_stale_24h, none.red_fail_untouched_4h]) !== '[0,0,0,0]') return simWorldFailure(`empty ${JSON.stringify(none)}`);

      // KPI tree link — the real liaison-map carries the four RUN-DOCTOR stages · measures = the situation keys above
      const map = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8')).map;
      if (!map) return simWorldFailure('liaison-map unreadable');
      const stages = map.kpiTree.stages.filter((s) => s.stage.startsWith('PR 재고'));
      const rows = stages.map((s) => [s.stage, s.owner, s.kpi, s.measure, s.want]);
      const wantRows = [
        ['PR 재고', 'TC', 'open_pr_inventory', 'openPrInventory', { at_most: 150 }],
        ['PR 재고-나이', 'TC', 'pr_age_p90_h', 'prAgeP90H', { at_most: 24 }],
        ['PR 재고-묵은 draft', 'TC', 'draft_stale_24h', 'draftStale24h', { at_most: 0 }],
        ['PR 재고-RED 방치', 'TC', 'red_fail_untouched_4h', 'redFailUntouched4h', { at_most: 0 }],
        ['PR 재고-통과 대기', 'RUN-DOCTOR', 'passed_waiting_1h', 'passedWaiting1h', { at_most: 0 }],
      ];
      if (JSON.stringify(rows) !== JSON.stringify(wantRows)) return simWorldFailure(`kpi tree stages ${JSON.stringify(rows)}`);
      for (const s of stages) {
        const d = map.rnr.domains.get(s.stage);
        if (!d || JSON.stringify([d.A, d.R]) !== JSON.stringify([[s.kpi === 'passed_waiting_1h' ? 'RUN-DOCTOR' : 'TC'], ['DSP', 'BRD']])) return simWorldFailure(`rnr ${s.stage} ${JSON.stringify(d && [d.A, d.R])}`);
      }

      // breach → the existing KPI-drop door: the weakest stage's owner (RUN-DOCTOR) is the one asked
      const situation = { at: new Date(NOW).toISOString(), targets: { lands_per_hour: 50, greens_per_hour: 10 }, ...m } as unknown as Situation;
      const addr = whyAddressee(map, situation, 'OP');
      if (addr.to !== 'TC' || !addr.stage?.startsWith('PR 재고')) return simWorldFailure(`breach addressee ${JSON.stringify(addr)}`);

      // repair off (the triage stops writing the inventory) → every PR 재고 stage reads unmeasured → one Rx each to RUN-DOCTOR
      const nodes = stages.map((s) => ({ stage: s.stage, owner: s.owner, kpi: s.kpi, measure: s.measure }));
      const off = unmeasuredRx(nodes, (k) => (NO_INVENTORY as unknown as Record<string, unknown>)[k], new Date(NOW), loadElanLedgerPolicy());
      if (off.length !== 5 || off.some((r) => r.actor !== (r.kpi === 'passed_waiting_1h' ? 'RUN-DOCTOR' : 'TC') || !r.symptom.startsWith('unmeasured: PR 재고'))) return simWorldFailure(`unmeasured Rx ${JSON.stringify(off.map((r) => [r.actor, r.kpi]))}`);
      const on = unmeasuredRx(nodes, (k) => (m as unknown as Record<string, unknown>)[k], new Date(NOW), loadElanLedgerPolicy());
      if (on.length !== 0) return simWorldFailure(`measured stages still opened ${on.length} unmeasured Rx`);
      return { ok: true };
    },
  },
];
