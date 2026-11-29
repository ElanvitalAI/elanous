// GRAPH-PR-TRIAGE — sim scene for PR-TRIAGE (graphs/triggers/pr-triage.yaml · owner loop:train-manager · 대표 11-29 22:3x «시뮬 검증 충분히»).
//   engine graph  = the real runGraph on the shipped graphs/triggers/pr-triage.yaml; count / run nodes answer through a fake runBash
//                   that runs the production input reader (triageInputs: receipt folders · land ledger · holds · board cells written
//                   into this scenario's test universe) ⊕ the kit (triageKpi · triageRows · applyTriage) ⊕ the real case ledger
//                   (reconcileIncidents · domain pr-triage). GitHub (ready · close) and the pregate launch are recorded, never called.
//   engine legacy = the kit's classification called directly on the same world (no disk, no graph, a set-deduped case door).
// One seed = one deterministic PR mix holding every class a–e ⊕ the guards (in-progress cell · unreadable board · held). Three runs per
// seed: run 1 · run 2 on the world run 1 left (readied → not draft · closed → gone) · run 3 on a fresh copy with the board unreadable.
// The expected class of every PR is the literal kind it was built as (the oracle below) — never the kit's own verdict (rule 11).
//   eln --test sim world run graph --seed 1 --engine both --only GRAPH-PR-TRIAGE
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { triageCellsFrom, triageInputs } from '../../../cli/land-graph-cli.js';
import {
  applyTriage, parsePrTriagePolicy, prAgingPolicyPath, TRIAGE_DOMAIN, triageKpi, triageRows,
  type TriageEffects, type TriageJob, type TriagePr, type TriageRow,
} from '../../../kit/pr-aging/index.js';
import { loadIncidentPolicy } from '../../../land-graph/lane-order.js';
import { coordinatorOf, reconcileIncidents, resolveOwner } from '../../../land-graph/refusal-incident.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const GRAPH = join(REPO, 'graphs', 'triggers', 'pr-triage.yaml');
const NOW = new Date('2026-11-29T13:00:00.000Z'); // 11-29 22:00 KST — the 68-GREEN-drafts reading
const HOUR = 3_600_000;
const RECEIPT_HOST = 'host-a'; // synthetic receipt host (resource-facts-literals: never a real host name)

/** How a synthetic PR is built — and therefore its expected class (the oracle). */
type Kind = 'ready' | 'pregate' | 'conflict' | 'mismatch' | 'stale-base' | 'close-none' | 'close-green' | 'keep-yellow' | 'candidate' | 'land' | 'held';
const ORACLE: Readonly<Record<Kind, { cls: string; incident?: string }>> = {
  ready: { cls: 'ready' }, pregate: { cls: 'pregate' }, conflict: { cls: 'incident', incident: 'merge-conflict' },
  mismatch: { cls: 'incident', incident: 'stale-head' }, 'stale-base': { cls: 'incident', incident: 'stale-base-revert' },
  'close-none': { cls: 'close' }, 'close-green': { cls: 'close' }, 'keep-yellow': { cls: 'keep' }, candidate: { cls: 'candidate' },
  land: { cls: 'land' }, held: { cls: 'keep' },
};
/** The same oracle with the board unreadable: nothing is closed (kept) and a candidate needs a readable «no cell». */
const ORACLE_BLIND: Readonly<Partial<Record<Kind, { cls: string }>>> = { 'close-none': { cls: 'keep' }, 'close-green': { cls: 'keep' }, 'keep-yellow': { cls: 'keep' }, candidate: { cls: 'wait' } };

interface WorldPr { readonly n: number; readonly kind: Kind; readonly head: string; readonly ageH: number; readonly draft: boolean; readonly cell?: string }
/** Synthetic 40-hex head: the distinguishing digits lead, so two heads never share the 12-char receipt-folder prefix. */
const hex = (n: number) => n.toString(16).padEnd(40, '0');

function buildWorld(seed: number): WorldPr[] {
  let x = (seed * 2654435761) >>> 0 || 1;
  const r = () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const plan: Array<[Kind, number, () => number]> = [
    ['ready', int(1, 3), () => int(1, 20)], ['pregate', int(1, 2), () => int(1, 20)], ['conflict', int(1, 2), () => int(1, 20)],
    ['mismatch', 1, () => int(25, 100)], ['stale-base', 1, () => int(1, 20)], ['close-none', int(1, 2), () => int(8 * 24, 30 * 24)],
    ['close-green', 1, () => int(8 * 24, 30 * 24)], ['keep-yellow', int(1, 2), () => int(8 * 24, 30 * 24)],
    ['candidate', int(1, 2), () => int(73, 160)], ['land', 1, () => int(1, 20)], ['held', 1, () => int(8 * 24, 30 * 24)],
  ];
  const out: WorldPr[] = [];
  let n = 50_000 + seed * 100;
  for (const [kind, count, age] of plan) for (let i = 0; i < count; i++) {
    n += 1;
    out.push({ n, kind, head: hex(n), ageH: age(), draft: kind !== 'land' && !(kind === 'close-none' && i === 1),
      ...(kind === 'keep-yellow' || kind === 'close-green' ? { cell: `CELL-SIM-${n}` } : {}) });
  }
  return out;
}

const toInfo = (p: WorldPr): PrInfo => ({ number: p.n, head: p.head, base: 'main', draft: p.draft, state: 'OPEN', title: `synthetic change ${p.n}`,
  author: 'SIM-AUTHOR', files: [], labels: [], body: p.kind === 'keep-yellow' ? `칸: ${p.cell}` : '' });
const boardOf = (w: readonly WorldPr[]): ChecklistItem[] => w.filter(p => p.cell).map((p): ChecklistItem => p.kind === 'keep-yellow'
  ? { id: p.cell!, title: `synthetic yellow cell ${p.n}`, status: 'yellow', updatedAt: NOW.toISOString(), updatedBy: 'SIM-BOARD' }
  : { id: p.cell!, title: `synthetic green cell ${p.n}`, status: 'green', evidence: `#${p.n}`, updatedAt: NOW.toISOString(), updatedBy: 'SIM-BOARD' });

/** The test universe of one engine run: receipt folders · land ledger · holds (graph engine reads them through triageInputs). */
function writeUniverse(root: string, w: readonly WorldPr[]): { seatRoot: string; stateRoot: string } {
  const seatRoot = join(root, 'seat'); const stateRoot = join(root, 'state');
  const put = (kind: 'PREGATE-GREEN' | 'PREGATE-RED', p: WorldPr, head: string, body: Record<string, unknown>) => {
    const dir = join(seatRoot, 'RES', 'evidence', kind, `${p.n}-${head.slice(0, 12)}-${RECEIPT_HOST}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: p.n, head, host: RECEIPT_HOST, ...body }));
    if (kind === 'PREGATE-GREEN') writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ status: body.status, head }));
  };
  const ledger: string[] = []; const holds: Record<string, unknown> = {};
  for (const p of w) {
    if (p.kind === 'ready') put('PREGATE-GREEN', p, p.head, { status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [] });
    if (p.kind === 'mismatch') put('PREGATE-GREEN', p, hex(p.n + 7_000_000), { status: 'GATES_PASS_REVIEW_REQUIRED', steps: [] }); // an older head
    if (p.kind === 'conflict') put('PREGATE-RED', p, p.head, { status: 'RED', steps: [{ name: 'merge-main', exit: 1 }] });
    if (p.kind === 'stale-base') ledger.push(JSON.stringify({ at: NOW.toISOString(), pr: p.n, head: p.head, mode: 'live', event: 'refused', cls: 'stale-base-revert', why: 'sim' }));
    if (p.kind === 'held') holds[String(p.n)] = { reason: 'sim hold', by: 'SIM-VETO', at: NOW.toISOString() };
  }
  mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
  writeFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'), ledger.length ? `${ledger.join('\n')}\n` : '');
  writeFileSync(join(stateRoot, 'land-graph', 'holds.json'), JSON.stringify(holds));
  return { seatRoot, stateRoot };
}

/** The legacy engine's view of the same world: TriagePr built straight from the kinds (no disk). */
const legacyInputs = (w: readonly WorldPr[], blind: boolean): TriagePr[] => w.map(p => ({
  pr: p.n, head: p.head, base: 'main', draft: p.draft, title: `synthetic change ${p.n}`, labels: [], headAt: { at: NOW.getTime() - p.ageH * HOUR, source: 'commit' },
  held: p.kind === 'held', green: p.kind === 'ready' ? 'LIGHT_PASS_NOT_FULL_GATE' : null, olderReceipt: p.kind === 'mismatch',
  redSteps: p.kind === 'conflict' ? ['merge-main'] : [], landRefusals: p.kind === 'stale-base' ? ['stale-base-revert'] : [],
  cell: blind ? undefined : p.kind === 'keep-yellow' ? { id: p.cell!, status: 'yellow' } : p.kind === 'close-green' ? { id: p.cell!, status: 'green' } : null,
}));

interface Calls { ready: number[]; close: number[]; pregate: number[]; mails: string[] }
interface RunOut { rows: TriageRow[]; actPrs: number[]; kpiBreaches: readonly string[] }

const fail = (diff: string, reason: string): SimWorldScenarioOutcome => ({ ok: false, diff, reason });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRAPH-PR-TRIAGE',
    title: 'PR triage: every open PR into exactly one class a–e · cell checked before close · head mismatch / conflict → case · no PR handled twice (seeds 1–5 · runGraph on the shipped graph and the kit)',
    async run(ctx) {
      const pol = parsePrTriagePolicy(readFileSync(prAgingPolicyPath(REPO), 'utf8'));
      const incidentPolicy = loadIncidentPolicy();
      if (!incidentPolicy) return fail('incident-policy-missing', 'graphs/loop-agents/land-steward/policies.yaml incident: unreadable');
      const seed = ctx.seed;
      const world0 = buildWorld(seed);
      const calls: Calls = { ready: [], close: [], pregate: [], mails: [] };
      const legacyCases = new Set<string>();

      const oneRun = async (tag: string, world: WorldPr[], blind: boolean, jobs: Record<string, TriageJob>): Promise<RunOut & { jobs: Record<string, TriageJob> } | string> => {
        const root = join(ctx.universeRoot, `seed-${seed}`, ctx.engine, blind ? 'blind' : 'main');
        const fx = (prs: readonly PrInfo[], stateRoot: string): TriageEffects => ({
          ready: n => { calls.ready.push(n); const i = world.findIndex(p => p.n === n); if (i >= 0) world[i] = { ...world[i]!, draft: false }; return { ok: true }; },
          close: n => { calls.close.push(n); const i = world.findIndex(p => p.n === n); if (i >= 0) world.splice(i, 1); return { ok: true }; },
          launchPregate: n => { calls.pregate.push(n); return { ok: true, pid: 1, log: `sim-${n}.log` }; },
          alive: () => true,
          incidents: rows => {
            if (ctx.engine === 'legacy') {
              for (const r of rows) { const k = `pr-${r.pr}-${r.incident}`; if (!legacyCases.has(k)) { legacyCases.add(k); calls.mails.push(k); } }
              return { opened: [], open: legacyCases.size };
            }
            const byNo = new Map(prs.map(p => [p.number, p] as const));
            const refusals = rows.map(r => { const info = byNo.get(r.pr)!; const owner = resolveOwner(info, incidentPolicy);
              return { pr: r.pr, head: r.head, cls: r.incident!, title: info.title, fix: r.why, owner, coordinator: coordinatorOf(owner.seat, incidentPolicy) }; });
            const t = reconcileIncidents({ stateRoot, policy: incidentPolicy, now: NOW, refusals, domain: TRIAGE_DOMAIN,
              openPrs: new Map(prs.map(p => [p.number, p.head] as const)), stillBlocked: new Set(rows.map(r => r.pr)),
              post: (_to, _body, o) => { calls.mails.push(o.correlationId); } });
            return { opened: t.opened, open: t.open };
          },
        });
        if (ctx.engine === 'legacy') {
          const inputs = legacyInputs(world, blind);
          const rows = triageRows(inputs, pol, NOW.getTime());
          const r = applyTriage(rows, pol, fx(world.map(toInfo), join(root, 'state')), jobs, NOW);
          return { rows, actPrs: r.acts.map(a => a.pr), kpiBreaches: triageKpi(inputs, pol, NOW.getTime()).breaches, jobs: r.jobs };
        }
        const u = writeUniverse(root, world);
        const cellOf = triageCellsFrom(blind ? null : boardOf(world));
        const deps = { stateRoot: u.stateRoot, listPrs: async () => world.map(toInfo),
          headTimes: () => new Map(world.map(p => [p.head, NOW.getTime() - p.ageH * HOUR] as const)) };
        const box: { out: RunOut | null; jobs: Record<string, TriageJob>; breaches: readonly string[] } = { out: null, jobs, breaches: [] };
        const graphRoot = join(root, `graph-${tag}`); mkdirSync(graphRoot, { recursive: true });
        const run = await runGraph(GRAPH, { quiet: true, deps: { root: graphRoot, runBash: async (_command, opts) => {
          const node = (JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { nodeId: string }).nodeId;
          const { prs, inputs } = await triageInputs(deps, { seatRoot: u.seatRoot, cellOf });
          if (node === 'count') { box.breaches = triageKpi(inputs, pol, NOW.getTime()).breaches; return { stdout: JSON.stringify({ outcome: box.breaches.length ? 'due' : 'idle' }), stderr: '', exitCode: 0 }; }
          const rows = triageRows(inputs, pol, NOW.getTime());
          const r = applyTriage(rows, pol, fx(prs, u.stateRoot), jobs, NOW);
          box.jobs = r.jobs; box.out = { rows, actPrs: r.acts.map(a => a.pr), kpiBreaches: box.breaches };
          return { stdout: JSON.stringify({ outcome: 'ok' }), stderr: '', exitCode: 0 };
        } } });
        if (run.status !== 'done') return `${tag}: graph status ${run.status} · ${run.reason ?? ''}`;
        if (JSON.stringify(run.path) !== JSON.stringify(['count', 'run', 'done'])) return `${tag}: path ${run.path.join('>')} ≠ count>run>done`;
        return box.out ? { ...box.out, jobs: box.jobs } : `${tag}: run node never ran`;
      };

      const check = (tag: string, r: RunOut, world: readonly WorldPr[], blind: boolean): string | null => {
        if (r.rows.length !== new Set(r.rows.map(x => x.pr)).size || r.rows.length !== world.length) return `${tag}: ${r.rows.length} rows for ${world.length} PRs`;
        if (r.actPrs.length !== new Set(r.actPrs).size) return `${tag}: a PR acted on twice in one run (${r.actPrs.join(',')})`;
        for (const p of world) {
          const want = (blind ? ORACLE_BLIND[p.kind] : undefined) ?? ORACLE[p.kind];
          const got = r.rows.find(x => x.pr === p.n)!;
          if (got.cls !== want.cls || (('incident' in want ? want.incident : undefined) ?? null) !== (got.incident ?? null)) return `${tag}: #${p.n} (${p.kind}) → ${got.cls}${got.incident ? `/${got.incident}` : ''} ≠ ${want.cls}${'incident' in want && want.incident ? `/${want.incident}` : ''}`;
        }
        return null;
      };

      // run 1 · run 2 on what run 1 left
      const world = world0.map(p => ({ ...p }));
      const r1 = await oneRun('run1', world, false, {});
      if (typeof r1 === 'string') return fail('graph-run', r1);
      const bad1 = check('run1', r1, world0, false);
      if (bad1) return fail('wrong-class', `seed ${seed} ${bad1}`);
      for (const cls of ['ready', 'pregate', 'incident', 'close', 'candidate']) if (!r1.rows.some(x => x.cls === cls)) return fail('class-missing', `seed ${seed}: no ${cls} row`);
      if (!r1.kpiBreaches.includes('green_draft_prs')) return fail('kpi', `seed ${seed}: green drafts did not breach (${r1.kpiBreaches.join(',')})`);
      const closedBefore = calls.close.slice();
      const r2 = await oneRun('run2', world, false, r1.jobs);
      if (typeof r2 === 'string') return fail('graph-run', r2);
      const twice = (xs: readonly (number | string)[]) => xs.filter((v, i) => xs.indexOf(v) !== i);
      for (const [what, xs] of [['ready', calls.ready], ['close', calls.close], ['pregate', calls.pregate], ['case mail', calls.mails]] as const) {
        const d = twice(xs as readonly (number | string)[]);
        if (d.length) return fail('duplicate', `seed ${seed}: ${what} twice across runs 1–2: ${d.join(',')}`);
      }
      const yellow = world0.filter(p => p.kind === 'keep-yellow' || p.kind === 'held').map(p => p.n);
      if (calls.close.some(n => yellow.includes(n))) return fail('closed-in-progress', `seed ${seed}: closed a PR whose cell is in progress / held (${calls.close.join(',')})`);
      const wantMails = world0.filter(p => p.kind === 'conflict' || p.kind === 'mismatch' || p.kind === 'stale-base').map(p => `pr-${p.n}-${ORACLE[p.kind].incident}`).sort();
      if (JSON.stringify([...calls.mails].sort()) !== JSON.stringify(wantMails)) return fail('cases', `seed ${seed}: case mails ${[...calls.mails].sort().join(',')} ≠ ${wantMails.join(',')}`);
      // run 3: a fresh copy of the seed world, board unreadable → nothing closed
      const blindWorld = world0.map(p => ({ ...p }));
      const before = calls.close.length; const caseMails = calls.mails.length;
      const r3 = await oneRun('blind', blindWorld, true, {});
      if (typeof r3 === 'string') return fail('graph-run', r3);
      const bad3 = check('blind', r3, world0, true);
      if (bad3) return fail('wrong-class', `seed ${seed} ${bad3}`);
      if (calls.close.length !== before) return fail('closed-blind', `seed ${seed}: closed ${calls.close.slice(before).join(',')} with the board unreadable`);
      const count = (k: string) => r1.rows.filter(x => x.cls === k).length;
      ctx.recorder.event('graph-pr-triage:seed', { engine: ctx.engine, seed, prs: world0.length,
        run1: { ready: count('ready'), pregate: count('pregate'), incident: count('incident'), close: count('close'), candidate: count('candidate'), keep: count('keep'), land: count('land') },
        closed: closedBefore.length, run2Acts: r2.actPrs.length, caseMails, blindCloses: 0 });
      return { ok: true };
    },
  },
];
