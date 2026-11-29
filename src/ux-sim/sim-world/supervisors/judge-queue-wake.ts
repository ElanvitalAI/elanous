// SIM-WORLD supervisors — JUD-LOOP-SIGN (대표 11-29 11:3x «JUD 루프 칸 땡기시죠» · 11:4x «시뮬레이션 잘하면서»). The 0.3.40 board at
// 11:2x: «judge now 18» · every judge seat IDLE · the butler signing none. Each scene drives the REAL judge-butler wake
// (wakeButler → runTick → judgeCell → src/kit/judge-queue planJudgeQueue) over facts from the REAL collector, tick after tick
// on one board and one butler home (time moves · the butler restarts = a fresh memory on the same home). Only the outside is
// faked: gh pr view, the receipt reader, the checklist write, the mail store (idempotent by key, as appendOnce) and the LLM
// (one must, met). Five seeds per scene, both engines. Expectations are independent literals (rule 11).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { wakeButler } from '../../../judge-butler/agent.js';
import type { ButlerPorts, ButlerView, TickReport } from '../../../judge-butler/body.js';
import { collectPrFacts, type CollectorDeps, type PrMeta } from '../../../judge-butler/collector.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { loadButlerSmart } from '../../../judge-butler/smart.js';
import type { Hold } from '../../../hold-ledger/hold-ledger.js';
import { loadJudgeQueuePolicy } from '../../../kit/judge-queue/index.js';
import { evidencePrRefs } from '../../../release-loop/green-triage.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-11-29T02:30:00.000Z');
const at = (min: number): Date => new Date(T0 + min * 60_000);
const head = (n: number): string => n.toString(16).padStart(8, '0').repeat(5).slice(0, 40);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const CRITERION = 'the cell\'s own merged PR carries a same-head receipt with focused exit 0';
const SEC_FILE = 'src/shell-runner/dispatch.ts';           // remote-exec (graphs/policies/security4-paths.yaml)
const SEC_TEST_FILE = 'src/shell-runner/dispatch.test.ts'; // a test of a security-4 path never makes the PR security-4

interface Pr { readonly pr: number; readonly cell: string; readonly files?: readonly string[]; readonly receiptHead?: string }
interface Mail { readonly key: string; readonly to: string; readonly body: string; readonly kind: string }
interface Board {
  readonly cells: Map<string, CellIn>;
  readonly mails: Mail[];
  tick(now: Date, opts?: { restart?: boolean; sign?: ButlerPorts['sign']; holds?: readonly Hold[] }): Promise<TickReport>;
}

const yellow = (id: string, pr: number): CellIn => ({ id, title: id, status: 'yellow', owner: 'TC', evidence: `#${pr} merged`, doneCriterion: CRITERION, updatedAt: at(-60).toISOString(), updatedBy: 'TC' });
const hold = (id: string, cells: string[]): Hold => ({ id, owner: 'OP', cells, reason: 'sim', unlock: 'expiry', createdAt: at(-30).toISOString(), createdBy: 'OP', expiresAt: at(600).toISOString(), state: 'active', narrowed: 0 });

/** One board ⊕ one butler home; every tick = one real wake over the current cells at `now`. */
function board(ctx: SimWorldScenarioContext, tag: string, engine: SimWorldEngine, cellsIn: readonly CellIn[], prs: readonly Pr[]): Board {
  const root = join(ctx.universeRoot, tag);
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const cells = new Map(cellsIn.map(c => [c.id, { ...c }] as const));
  const byPr = new Map(prs.map(p => [p.pr, p] as const));
  const mails: Mail[] = [];
  let memory = fileMemory(join(root, 'butler'));
  const deps = (): CollectorDeps => ({
    merged: new Map(prs.map(p => [p.pr, 'f'.repeat(40)] as const)), landedHead: pr => head(pr), cacheDir: join(root, 'butler'),
    prMeta: (pr): PrMeta | null => { const p = byPr.get(pr); return p ? { head: head(pr), files: [...(p.files ?? [`src/sim-${pr}.ts`])], title: `fix(x): ${p.cell.toLowerCase()}`, body: `칸: ${p.cell} (0.3.40 P0 · owner TC)`, headRef: `fix/${p.cell.toLowerCase()}` } : null; },
    receipt: (pr, h) => { const r = byPr.get(pr)?.receiptHead ?? h; return { head: r, dir: `PREGATE-GREEN/${pr}-${r.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 7, fail: 0 } }; },
    security: () => [], cells: [...cells.values()], pipelineCells: () => [],
  });
  return {
    cells, mails,
    async tick(now, opts = {}) {
      if (opts.restart) memory = fileMemory(join(root, 'butler')); // the butler process restarted: same home, fresh memory
      const d = deps();
      const facts = (c: CellIn) => collectPrFacts(evidencePrRefs(c.evidence ?? ''), d);
      const ports: ButlerPorts = {
        memory, merged: new Set(prs.map(p => p.pr)),
        sign: opts.sign ?? ((id, evidence, expected) => {
          const c = cells.get(id);
          if (!c || c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved');
          Object.assign(c, { status: 'green', evidence, updatedBy: 'JUDGE-BUTLER', updatedAt: now.toISOString() });
        }),
        readCell: id => (cells.has(id) ? { ...cells.get(id)! } : null), freshFacts: facts, expireHolds: () => [],
        post: (key, to, body, kind = 'request') => { if (mails.some(m => m.key === key)) return null; mails.push({ key, to, body, kind }); return 900 + mails.length; },
        answerHand: () => null, escalateHand: () => null,
        decomposeCriterion: async () => ({ trusted: true, requirements: [{ id: 'R1', text: CRITERION, classification: 'must' }] }),
        judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(r => ({ id: r.id, classification: r.classification ?? 'must', fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'sim' })) }),
      };
      const all = [...cells.values()];
      const view: ButlerView = { now, version: '0.3.40', cells: all.map(c => ({ ...c })), prFacts: collectPrFacts(all.flatMap(c => evidencePrRefs(c.evidence ?? '')), d), holds: opts.holds ?? [], blocks: [], hands: [] };
      let smart = null;
      if (engine === 'graph') { const s = loadButlerSmart(); if (!s.cfg) throw new Error(`agent.yaml refused: ${s.errors.join(' · ')}`); smart = { cfg: s.cfg, l0: 'JUD' }; }
      return (await wakeButler({ view, ports, smart })).tick;
    },
  };
}

const seeds = (s: number): number[] => [s, s + 1, s + 2, s + 3, s + 4];
async function scene(ctx: SimWorldScenarioContext, tag: string, body: (seed: number) => Promise<SimWorldScenarioOutcome | null>): Promise<SimWorldScenarioOutcome> {
  for (const seed of seeds(ctx.seed)) { const out = await body(seed); if (out) return out; }
  ctx.recorder.event('judge-queue:scene', { scenario: ctx.scenarioId, engine: ctx.engine, seeds: 5, tag });
  return { ok: true };
}
const lanes = (t: TickReport): Record<string, string> => Object.fromEntries((t.queue ?? []).map(q => [q.cell, `${q.lane}:${q.reason}`]));
const wakes = (mails: readonly Mail[]): string[] => mails.filter(m => m.key.startsWith('jud-wake:')).map(m => `${m.key}>${m.to}`);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JQ-QUEUE-18',
    title: '«judge now 18» · every judge seat IDLE → the butler signs the 12 that meet done-when itself · 2 security-4 ⊕ 2 HOLD-named wake the first judge seat (lane jud) · 2 E4 cells sit in lane evidence (never woken) · one queue for green-triage',
    async run(ctx) {
      const rota = loadJudgeQueuePolicy().rota;
      return scene(ctx, 'queue-18', async (seed) => {
        const base = 41000 + seed * 100; const stem = `JQ${seed}`;
        const ok = Array.from({ length: 12 }, (_, i) => ({ id: `${stem}-OK${i + 1}`, pr: base + i }));
        const sec = [0, 1].map(i => ({ id: `${stem}-SEC${i + 1}`, pr: base + 20 + i }));
        const held = [0, 1].map(i => ({ id: `${stem}-HELD${i + 1}`, pr: base + 30 + i }));
        const e4 = [0, 1].map(i => ({ id: `${stem}-X${i + 1}-E4`, pr: base + 40 + i }));
        const all = [...ok, ...sec, ...held, ...e4];
        const b = board(ctx, `q18-${ctx.engine}-s${seed}`, ctx.engine, all.map(c => yellow(c.id, c.pr)),
          all.map(c => ({ pr: c.pr, cell: c.id, ...(sec.includes(c) ? { files: [SEC_FILE] } : {}) })));
        const t = await b.tick(at(0), { holds: [hold(`HOLD-${stem}`, held.map(h => h.id.toUpperCase()))] });
        const signed = [...b.cells.values()].filter(c => c.status === 'green' && c.updatedBy === 'JUDGE-BUTLER').map(c => c.id).sort();
        if (!same(signed, ok.map(c => c.id).sort())) return fail('not-signed', `seed ${seed} ${ctx.engine}: signed ${JSON.stringify(signed)} refused ${JSON.stringify(t.signRefused)}`);
        const want = Object.fromEntries([...sec.map(c => [c.id, 'jud:security-4']), ...held.map(c => [c.id, 'jud:hold']), ...e4.map(c => [c.id, 'evidence:missing'])].sort());
        const got = Object.fromEntries(Object.entries(lanes(t)).sort());
        if (!same(got, want)) return fail('lanes', `seed ${seed} ${ctx.engine}: ${JSON.stringify(got)}`);
        // the security-4 card already went to the L0 (= rota[0]) — it counts as wake #0, so only the HOLD cells get a jud-wake mail
        const w = wakes(b.mails).sort();
        const wantW = held.map(c => `jud-wake:${c.id}:0>${rota[0]}`).sort();
        if (!same(w, wantW)) return fail('wakes', `seed ${seed} ${ctx.engine}: ${JSON.stringify(w)} (want ${JSON.stringify(wantW)})`);
        if (!same(b.mails.filter(m => m.key.startsWith('security:')).map(m => m.to), [rota[0], rota[0]])) return fail('security-card', `seed ${seed} ${ctx.engine}: ${JSON.stringify(b.mails.map(m => [m.key, m.to]))}`);
        if (!t.queueKpi || t.queueKpi.butler !== 0 || t.queueKpi.jud !== 4 || t.queueKpi.evidence !== 2) return fail('kpi', `seed ${seed} ${ctx.engine}: ${JSON.stringify(t.queueKpi)}`);
        return null;
      });
    },
  },
  {
    id: 'JQ-READBACK-NEXT-JUD',
    title: 'a woken judge seat that does not start within readback (15 min) → the next judge seat · the seat that updates the cell = started, no more wakes · a cell no seat starts → down the whole rota then ONE card to the L0 · the wait age grows in the KPI',
    async run(ctx) {
      const p = loadJudgeQueuePolicy(); const rb = p.readbackMin; const rota = p.rota;
      return scene(ctx, 'readback', async (seed) => {
        const base = 42000 + seed * 100; const a = `RB${seed}-A`; const z = `RB${seed}-Z`;
        const b = board(ctx, `rb-${ctx.engine}-s${seed}`, ctx.engine, [yellow(a, base), yellow(z, base + 1)], [{ pr: base, cell: a, files: [SEC_FILE] }, { pr: base + 1, cell: z, files: [SEC_FILE] }]);
        await b.tick(at(0));
        await b.tick(at(rb - 1));
        if (wakes(b.mails).length) return fail('early-wake', `seed ${seed} ${ctx.engine}: ${JSON.stringify(wakes(b.mails))}`);
        await b.tick(at(rb));
        const w1 = wakes(b.mails).sort();
        if (!same(w1, [`jud-wake:${a}:1>${rota[1]}`, `jud-wake:${z}:1>${rota[1]}`])) return fail('no-next-seat', `seed ${seed} ${ctx.engine}: ${JSON.stringify(w1)}`);
        // the second judge seat starts on A (its own update) — A is read back as started
        Object.assign(b.cells.get(a)!, { updatedAt: at(rb + 2).toISOString(), updatedBy: `${rota[1]}`, evidence: `${b.cells.get(a)!.evidence} · ${rota[1]} 판정 착수` });
        let t: TickReport | null = null;
        for (let k = 2; k <= rota.length + 1; k++) t = await b.tick(at(rb * k));
        const aw = wakes(b.mails).filter(m => m.startsWith(`jud-wake:${a}:`));
        if (!same(aw, [`jud-wake:${a}:1>${rota[1]}`])) return fail('started-rewoken', `seed ${seed} ${ctx.engine}: ${JSON.stringify(aw)}`);
        const zw = wakes(b.mails).filter(m => m.startsWith(`jud-wake:${z}:`));
        const wantZ = [...rota.slice(1).map((s, i) => `jud-wake:${z}:${i + 1}>${s}`), `jud-wake:${z}:escalate>${p.escalateTo}`];
        if (!same(zw, wantZ)) return fail('rota', `seed ${seed} ${ctx.engine}: ${JSON.stringify(zw)} (want ${JSON.stringify(wantZ)})`);
        await b.tick(at(rb * (rota.length + 4)));
        if (wakes(b.mails).filter(m => m.startsWith(`jud-wake:${z}:`)).length !== wantZ.length) return fail('escalate-twice', `seed ${seed} ${ctx.engine}: ${JSON.stringify(wakes(b.mails))}`);
        if (!t?.queueKpi || t.queueKpi.humanWaitMaxMin !== rb * (rota.length + 1)) return fail('wait-kpi', `seed ${seed} ${ctx.engine}: ${JSON.stringify(t?.queueKpi)}`);
        return null;
      });
    },
  },
  {
    id: 'JQ-EDGES',
    title: 'edges: receipt on another head → not signed, lane evidence · a test file of a security-4 path → signed, the security-4 file itself never (misclassification 0) · two judges on one cell (JUD greens it mid-sign) → one green, the butler never double-signs · the butler restarts between ticks → no duplicate wake, the readback continues',
    async run(ctx) {
      const p = loadJudgeQueuePolicy(); const rota = p.rota;
      return scene(ctx, 'edges', async (seed) => {
        const base = 43000 + seed * 100; const s = `ED${seed}`;
        const ids = { headMiss: `${s}-HEADMISS`, testOnly: `${s}-TESTONLY`, sec: `${s}-SEC`, race: `${s}-RACE` };
        const b = board(ctx, `ed-${ctx.engine}-s${seed}`, ctx.engine, [yellow(ids.headMiss, base), yellow(ids.testOnly, base + 1), yellow(ids.sec, base + 2), yellow(ids.race, base + 3)], [
          { pr: base, cell: ids.headMiss, receiptHead: head(base + 77) },
          { pr: base + 1, cell: ids.testOnly, files: [SEC_TEST_FILE] },
          { pr: base + 2, cell: ids.sec, files: [SEC_FILE, SEC_TEST_FILE] },
          { pr: base + 3, cell: ids.race },
        ]);
        let butlerSigns = 0;
        const sign: ButlerPorts['sign'] = (id, evidence, expected) => {
          const c = b.cells.get(id)!;
          if (id === ids.race && c.status === 'yellow') Object.assign(c, { status: 'green', evidence: `${c.evidence} · JUD 직접 판정`, updatedBy: 'JUD', updatedAt: at(0).toISOString() }); // the other judge wins
          if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved');
          butlerSigns++; Object.assign(c, { status: 'green', evidence, updatedBy: 'JUDGE-BUTLER', updatedAt: at(0).toISOString() });
        };
        const t0 = await b.tick(at(0), { sign });
        const st = (id: string) => `${b.cells.get(id)!.status}:${b.cells.get(id)!.updatedBy}`;
        const got = [st(ids.headMiss), st(ids.testOnly), st(ids.sec), st(ids.race)];
        if (!same(got, ['yellow:TC', 'green:JUDGE-BUTLER', 'yellow:TC', 'green:JUD'])) return fail('edge-verdicts', `seed ${seed} ${ctx.engine}: ${JSON.stringify(got)} refused ${JSON.stringify(t0.signRefused)}`);
        if (butlerSigns !== 1) return fail('double-sign', `seed ${seed} ${ctx.engine}: butler signs ${butlerSigns}`);
        const l = lanes(t0);
        if (l[ids.headMiss] !== 'evidence:missing' || l[ids.sec] !== 'jud:security-4' || ids.testOnly in l) return fail('edge-lanes', `seed ${seed} ${ctx.engine}: ${JSON.stringify(l)}`);
        // restart between ticks: same home, fresh memory — no duplicate wake before readback · exactly one next-seat wake after it
        const t1 = await b.tick(at(5), { restart: true });
        if (ids.race in lanes(t1) || butlerSigns !== 1) return fail('race-requeued', `seed ${seed} ${ctx.engine}: ${JSON.stringify(lanes(t1))} butler signs ${butlerSigns}`);
        await b.tick(at(p.readbackMin), { restart: true });
        await b.tick(at(p.readbackMin + 1), { restart: true });
        const w = wakes(b.mails);
        if (!same(w, [`jud-wake:${ids.sec}:1>${rota[1]}`])) return fail('restart-wakes', `seed ${seed} ${ctx.engine}: ${JSON.stringify(w)}`);
        if (b.mails.filter(m => m.key === `security:${ids.sec}`).length !== 1) return fail('restart-card', `seed ${seed} ${ctx.engine}: ${JSON.stringify(b.mails.map(m => m.key))}`);
        return null;
      });
    },
  },
];
