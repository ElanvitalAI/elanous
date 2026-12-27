// SIM-WORLD supervisors · KPI-OWNERS (CEO 11-29 16:2x «관측만 하고 책임은 없던 현상, 지금 다 개선되었나요?» · D-20261129-04 감독
//구조 변경 = 시뮬 필수). Every scene drives the REAL doors on a temp universe: the real `eln loop trigger register` action
// (commander · src/loops/trigger-cli.ts), the real trigger registry (temp sqlite), the real run-doctor body with its real loop
// lane reader (liveLoopDeps — only retry/rail/post are ports), the real kit/case-ledger and kit/supervisor-index/owners over the
// shipped graphs/ tree. Expectations are independent literals (rule 11).
//   KPI-OWN-REFUSE   — a detector with no owner supervisor, and one naming an agent the tree does not have, are refused at the
//                      register door (refusal line · install pass = drift row, rc 0 · #47172) · the owned shipped detector next to them registers (rows = 1).
//   KPI-OWN-FIRE     — the owned detector's last fire ends in exception → ONE loop-exception case owned by `loop:<owner>` and
//                      ONE card to its seat naming the owner · past dead_loop_retry_min the deputy retries once as a note ·
//                      a further tick on the same exception writes nothing more (no double fire).
//   KPI-OWN-BURST    — 유료 버스트 호스트 준비 상태 (OP 11-29 16:4x): the shipped res-burst-lease nodes on the real res-nodes code ⊕ the
//                      real kit/incident ledger — a failed ready run raises ONE incident (owner GUARDIAN · coordinator OP · P1),
//                      a second failure merges · a ready run resolves it · the mark node writes the snapshot the guardian KPI
//                      burst_hosts_ready reads (guardian agent.yaml · listed KPI reading 0 → breach · 1 → ok).
//   KPI-OWN-SHIPPED  — the shipped tree: 0 KPIs without an owner · 0 KPIs with two owners · 0 detectors nobody owns · each
//                      detector in exactly one supervises row · top = the six supervisors · the deleted detectors are gone and
//                      their job is named by the guardian sub that absorbed it.
import { readGraphFile, oldFormText } from '../../../graph-v2/graph-document.js';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { parse } from 'yaml';
import { registerTriggerCommands, TRIGGER_DECLARATION_DRIFT_LOG } from '../../../loops/trigger-cli.js';
import { loopCronLogPath } from '../../../loops/loop-log.js';
import { listTriggers, openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { liveLoopDeps, type LoopExceptionDeps } from '../../../loop-agent/bodies/loop-exceptions.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { DEPUTY_PREFIX } from '../../../kit/case-ledger/episode.js';
import { accountability } from '../../../kit/supervisor-index/owners.js';
import { loadIncidentPolicy, raise as incidentRaise, readIncidents, resolve as incidentResolve, type IncidentIo } from '../../../kit/incident/index.js';
import { runNode, type NodeContext, type NodeDeps } from '../../../res-graphs/res-nodes.js';
import { lintSupervisor } from '../../../loop-agent/v3/supervisor.js';
import { kpiReadings } from '../../../loop-agent/v3/listed.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const MIN = 60_000; // not-policy: unit conversion (1 minute in ms · the scenario clock unit)
/** Detectors this change deletes (absorbed by a guardian sub) → the sub id whose absorbs: names it. */
const DELETED: ReadonlyArray<readonly [string, string]> = [['machine-sanitize', 'macrophage'], ['secret-exposure', 'keys'], ['resource-heartbeat-collect', 'pulse'], ['host-reservation-watch', 'lease']];
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
/** Shipped owned detectors the seeds rotate through (graph id → its owner supervisor · literal, rule 11). */
const SHIPPED: ReadonlyArray<readonly [string, string]> = [['world-sweep', 'guardian'], ['board-steward', 'dsp'], ['dev-review-post-impl', 'judge-butler'], ['gh-mirror', 'guardian'], ['op-pulse', 'guardian']];

/** A temp tree: the shipped detector verbatim + unowned + unknown + multi-owner + empty-owner copies · the owner's agent.yaml only. */
function tree(root: string, graph: string, owner: string): void {
  const t = join(root, 'graphs', 'triggers');
  mkdirSync(t, { recursive: true });
  const text = oldFormText(readFileSync(join(REPO, 'graphs', 'triggers', `${graph}.yaml`), 'utf8'), join(REPO, 'graphs', 'triggers', `${graph}.yaml`));
  writeFileSync(join(t, `${graph}.yaml`), text);
  const stripped = text.replace(/\nsupervisors:\n(?: {2}.*\n)+/u, '\n').replace(`graph_id: ${graph}`, 'graph_id: orphan-watch');
  writeFileSync(join(t, 'orphan-watch.yaml'), stripped);
  writeFileSync(join(t, 'ghost-watch.yaml'), text.replace(`graph_id: ${graph}`, 'graph_id: ghost-watch').replace(`loop:${owner}@1`, 'loop:macrophage@1'));
  const twoOwners = text
    .replace(`graph_id: ${graph}`, 'graph_id: two-owners-watch')
    .replace(/\nsupervisors:\n(?: {2}.*\n)+/u, `\nsupervisors:\n  - { ref: 'loop:${owner}@1', role: primary }\n  - { ref: 'loop:rival@1', role: primary }\n`);
  writeFileSync(join(t, 'two-owners-watch.yaml'), twoOwners);
  const emptyOwner = text
    .replace(`graph_id: ${graph}`, 'graph_id: empty-owner-watch')
    .replace(/\nsupervisors:\n(?: {2}.*\n)+/u, `\nsupervisors:\n  - { ref: '', role: primary }\n`);
  writeFileSync(join(t, 'empty-owner-watch.yaml'), emptyOwner);
  mkdirSync(join(root, 'graphs', 'loop-agents', owner), { recursive: true });
  copyFileSync(join(REPO, 'graphs', 'loop-agents', owner, 'agent.yaml'), join(root, 'graphs', 'loop-agents', owner, 'agent.yaml'));
}

async function register(root: string, state: string): Promise<{ exit: number; rows: string[]; refused: string[]; drift: string[] }> {
  const prevExit = process.exitCode; const errs: string[] = [];
  const origErr = console.error; const origLog = console.log;
  console.error = (...a: unknown[]) => { errs.push(a.map(String).join(' ')); };
  console.log = () => {};
  let exit = 0;
  // An installed state root is owner-only; the loop log (the install pass writes refusal drift there · #45579) refuses a group-writable
  // one, so the scene's root must not inherit the host umask.
  for (const dir of [state, join(state, 'loop-logs')]) { mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700); }
  try {
    process.exitCode = 0;
    const program = new Command().exitOverride();
    registerTriggerCommands(program.command('loop'), { root, stateRoot: state, reconcileTabs: async () => {} });
    await program.parseAsync(['node', 'eln', 'loop', 'trigger', 'register', '--update', '--state-root', state]);
    exit = Number(process.exitCode ?? 0);
  } finally { process.exitCode = prevExit ?? 0; console.error = origErr; console.log = origLog; }
  const db = openTriggerRegistry(state);
  const driftLog = loopCronLogPath(TRIGGER_DECLARATION_DRIFT_LOG, state);
  const drift = existsSync(driftLog) ? readFileSync(driftLog, 'utf8').trim().split('\n').filter(Boolean).map(l => String((JSON.parse(l) as { graphId?: unknown }).graphId)) : [];
  try { return { exit, rows: listTriggers(db).map(r => `${r.graphId}:${r.supervisor ?? '-'}`), refused: errs.filter(e => e.startsWith('refused ')), drift }; } finally { db.close(); }
}

function exceptionFire(state: string, graphId: string, window: string, runId: string, at: string): void {
  const db = openTriggerRegistry(state);
  try {
    db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, run_id, dispatched_at, error, updated_at)
      VALUES (?, ?, 'live', 'exception', 2, ?, ?, ?, ?)`).run(graphId, window, runId, window, 'goal not met after 2 attempts', at);
  } finally { db.close(); }
}

async function doctorTick(state: string, now: Date, posts: Array<{ key: string; to: string; body: string }>, retries: string[]) {
  const live = liveLoopDeps(state, (key, to, body) => { if (posts.some(p => p.key === key)) return null; posts.push({ key, to, body }); return 204_000 + posts.length; });
  const loops: LoopExceptionDeps = { ...live, railAt: () => null, retry: (g, w) => { retries.push(`${g}@${w}`); return { ok: true, line: 're-armed' }; } };
  const deps: RunDoctorDeps = { redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false,
    diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: '' }), recordRetry: () => {}, loops };
  const card = loadCard('run-doctor');
  const ports: AgentPorts = { memory: fileAgentMemory(state, card.id, card.supervisor), post: () => null, beat: () => {}, speak: () => {}, llm: null };
  return tickAgent(card, createBody({ stateRoot: state, card }, deps), ports, now);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'KPI-OWN-REFUSE',
    title: 'register door: a detector with no owner supervisor (and one naming a demoted agent) is refused · the owned shipped detector beside it registers',
    async run(ctx) {
      for (const seed of [ctx.seed, ctx.seed + 1, ctx.seed + 2, ctx.seed + 3, ctx.seed + 4]) {
        const [graph, owner] = SHIPPED[seed % SHIPPED.length]!;
        const root = join(ctx.universeRoot, `refuse-${seed}`); tree(root, graph, owner);
        const r = await register(root, join(root, 'state'));
        ctx.recorder.event('sup:kpi-owners-refuse', { seed, graph, ...r });
        // RAIL-TRIGGER-REGISTER-AUTOPSY-SUB (#47172): this is the install pass (--update, no files) — a never-registered declaration it
        // refuses is drift (rc 0 · one drift-log row each), not a failed pass; the refusal line stays.
        if (r.exit !== 0) return fail('exit', `seed ${seed}: exit ${r.exit}`);
        if (JSON.stringify([...r.drift].sort()) !== JSON.stringify(['empty-owner-watch', 'ghost-watch', 'orphan-watch', 'two-owners-watch']))
          return fail('drift', `seed ${seed}: ${JSON.stringify(r.drift)}`);
        if (JSON.stringify(r.rows) !== JSON.stringify([`${graph}:${owner}`])) return fail('rows', `seed ${seed}: ${JSON.stringify(r.rows)}`);
        if (
          r.refused.length !== 4
          || !r.refused.some(l => l.includes('orphan-watch: no owner supervisor'))
          || !r.refused.some(l => l.includes('owner supervisor macrophage has no'))
          || !r.refused.some(l => l.includes('two-owners-watch: no owner supervisor'))
          || !r.refused.some(l => l.includes('empty-owner-watch: no owner supervisor'))
        )
          return fail('refused', `seed ${seed}: ${JSON.stringify(r.refused)}`);
      }
      return { ok: true };
    },
  },
  {
    id: 'KPI-OWN-FIRE',
    title: 'an owned detector fires an exception → one case owned by loop:<owner> · one card to its seat naming the owner · a second tick adds nothing (no double fire)',
    async run(ctx) {
      for (const seed of [ctx.seed, ctx.seed + 1, ctx.seed + 2, ctx.seed + 3, ctx.seed + 4]) {
        const [graph, owner] = SHIPPED[seed % SHIPPED.length]!;
        const root = join(ctx.universeRoot, `fire-${seed}`); tree(root, graph, owner);
        const state = join(root, 'state');
        await register(root, state);
        const T = Date.parse('2026-11-29T08:00:00Z');
        const window = new Date(T).toISOString();
        exceptionFire(state, graph, window, `run-${seed}`, new Date(T + 2 * MIN).toISOString());
        const posts: Array<{ key: string; to: string; body: string }> = []; const retries: string[] = [];
        // tick 1 opens the case (first failure → ① retry · acting) · tick 2 past the 60-min case SLA → the ONE card (escalated)
        // · tick 3 past dead_loop_retry_min (DEAD-LOOP-DEPUTY #42820) → the deputy retries it once more, as a NOTE (no state move · no card)
        // · tick 4 on the same exception inside the deputy interval → nothing more
        const t1 = T + (10 + seed) * MIN;
        for (const at of [t1, t1 + 61 * MIN, t1 + 66 * MIN, t1 + 71 * MIN]) await doctorTick(state, new Date(at), posts, retries);
        const cases = readCases(state, 'loop-exception');
        ctx.recorder.event('sup:kpi-owners-fire', { seed, graph, cases: cases.map(c => `${c.id}:${c.owner}:${c.history.map(h => h.state).join('>')}`), posts: posts.map(p => `${p.to}:${p.key}`), retries });
        if (cases.length !== 1) return fail('one-case', `seed ${seed}: ${cases.length}`);
        if (cases[0]!.owner !== `loop:${owner}`) return fail('case-owner', `seed ${seed}: ${cases[0]!.owner}`);
        const moves = cases[0]!.history.filter(h => !h.note); const notes = cases[0]!.history.filter(h => h.note);
        if (moves.map(h => h.state).join('>') !== 'detected>acting>escalated') return fail('ladder', `seed ${seed}: ${cases[0]!.history.map(h => h.state).join('>')}`);
        if (notes.length !== 1 || !notes[0]!.why.startsWith(DEPUTY_PREFIX)) return fail('one-deputy-note', `seed ${seed}: ${JSON.stringify(notes.map(h => h.why.slice(0, 80)))}`);
        if (JSON.stringify(retries) !== JSON.stringify([`${graph}@${window}`, `${graph}@${window}`])) return fail('normalize-then-deputy-retry', `seed ${seed}: ${JSON.stringify(retries)}`);
        if (posts.length !== 1) return fail('one-card', `seed ${seed}: ${JSON.stringify(posts.map(p => p.key))}`);
        const rawOwner = String((readGraphFile(join(REPO, 'graphs', 'triggers', `${graph}.yaml`)) as { loop: { owner: string } }).loop.owner).toUpperCase();
        // DECISION-TIERS-COORDINATOR-OWN (#42011 · decision-routing.yaml loop-exception): OP-owned trigger exceptions route to TC.
        const seat = rawOwner === 'OP' ? 'TC' : rawOwner;
        if (posts[0]!.to !== seat) return fail('card-seat', `seed ${seed}: ${posts[0]!.to} ≠ ${seat}`);
        if (!posts[0]!.body.includes(`책임 감독 loop:${owner}`)) return fail('card-names-owner', `seed ${seed}: ${posts[0]!.body.slice(0, 160)}`);
      }
      return { ok: true };
    },
  },
  {
    id: 'KPI-OWN-BURST',
    title: 'paid burst host readiness is the guardian KPI: a failed ready run = one incident (merges) · a ready run resolves it · the snapshot drives burst_hosts_ready',
    async run(ctx) {
      const graph = readGraphFile(join(REPO, 'graphs', 'triggers', 'res-burst-lease.yaml')) as { graph_id: string; nodes: Array<{ node_id: string; input?: Record<string, unknown> }> };
      const input = (id: string) => graph.nodes.find(n => n.node_id === id)?.input ?? {};
      const guardian = lintSupervisor('guardian', join(REPO, 'graphs', 'loop-agents')).compiled!;
      const policy = loadIncidentPolicy().policy!;
      for (const seed of [ctx.seed, ctx.seed + 1, ctx.seed + 2, ctx.seed + 3, ctx.seed + 4]) {
        const host = `burst-sim-${seed}`;   // a sim universe burst host (the seed names it)
        const base = join(ctx.universeRoot, `burst-${seed}`); const seats = join(base, 'seat-state'); const state = join(base, 'state');
        const res = join(seats, 'RES', 'graph-state'); mkdirSync(join(res, 'runs'), { recursive: true });
        const T = Date.parse('2026-11-29T09:00:00Z'); let clock = T;
        const mails: string[] = [];
        const io: IncidentIo = { stateRoot: state, policy, notify: n => { mails.push(`${n.to}:${n.key}`); } };
        const deps: NodeDeps = { now: () => new Date(clock), burstHosts: () => [host], actuate: () => ({ status: 0, stdout: 'ok', stderr: '' }),
          incident: { raise: (i, now) => incidentRaise(io, i, now).outcome, resolve: (k, why, now) => (incidentResolve(io, k, { by: `graph:${graph.graph_id}`, why }, now) ? 'resolved' : 'none') } };
        const node = (id: string, cmd: string, runId: string): Record<string, unknown> => {
          writeFileSync(join(res, 'runs', `${runId}.json`), JSON.stringify({ host, leaseId: `lease-${runId}`, purpose: 'ready-pool' }));
          const c: NodeContext = { graphId: graph.graph_id, runId, input: { stage: 'live', vars: { stateRoot: state, seatState: seats } }, nodeInput: input(id) };
          return runNode(cmd, c, deps);
        };
        const kpi = () => { const f = join(state, 'loop-agents', 'guardian', 'burst-ready.json'); return kpiReadings(guardian, name => name === 'burst-ready.json' && existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null).find(k => k.name === 'burst_hosts_ready'); };
        const f1 = node('fail', 'run-fail', 'r1'); clock += 5 * MIN;
        const f2 = node('fail', 'run-fail', 'r2'); node('mark', 'window-done', 'r2'); const k0 = kpi(); clock += 30 * MIN;
        const open = readIncidents(io).filter(i => i.state !== 'resolved').map(i => `${i.key}:${i.owner}`);
        const ok = node('pool_ready', 'ready-mark', 'r3'); node('mark', 'window-done', 'r3'); const k1 = kpi();
        const after = readIncidents(io).filter(i => i.state !== 'resolved').length;
        ctx.recorder.event('sup:kpi-owners-burst', { seed, host, f1: f1.incident, f2: f2.incident, ok: ok.incident, open, after, k0: k0?.value, k1: k1?.value, mails });
        if (f1.incident !== 'opened' || f2.incident !== 'merged') return fail('raise-merge', `seed ${seed}: ${String(f1.incident)} ${String(f2.incident)}`);
        if (JSON.stringify(open) !== JSON.stringify([`burst-not-ready:${host}:GUARDIAN`])) return fail('one-incident-owner', `seed ${seed}: ${JSON.stringify(open)}`);
        if (JSON.stringify(mails) !== JSON.stringify([`GUARDIAN:burst-not-ready:${host}`])) return fail('one-mail', `seed ${seed}: ${JSON.stringify(mails)}`);
        if (ok.incident !== 'resolved' || after !== 0) return fail('resolve', `seed ${seed}: ${String(ok.incident)} open ${after}`);
        if (k0?.value !== 0 || k0.ok !== false) return fail('kpi-breach', `seed ${seed}: ${JSON.stringify(k0)}`);
        if (k1?.value !== 1 || k1.ok !== true) return fail('kpi-ok', `seed ${seed}: ${JSON.stringify(k1)}`);
      }
      return { ok: true };
    },
  },
  {
    id: 'KPI-OWN-SHIPPED',
    title: 'shipped tree: 0 unowned KPIs · 0 KPIs with two owners · 0 detectors nobody owns · one supervises row per detector · deleted detectors gone and named by the guardian sub that absorbed them',
    async run(ctx) {
      // This scene's seeds rotate deleted declarations; the shipped tree is one immutable input snapshot.
      const a = accountability(REPO);
      const rows = new Map<string, string[]>();
      for (const id of a.agents) {
        const j = parse(readFileSync(join(REPO, 'graphs', 'loop-agents', id, 'agent.yaml'), 'utf8')) as { supervises?: Array<{ graph: string }> };
        for (const s of j.supervises ?? []) rows.set(s.graph, [...(rows.get(s.graph) ?? []), id]);
      }
      const twice = [...rows].filter(([graph, owners]) => {
        if (owners.length <= 1) return false;
        if (new Set(owners).size !== owners.length) return true;
        const decl = a.detectors.find(d => d.graph === graph);
        const doc = decl ? parse(readFileSync(join(REPO, decl.file), 'utf8')) as { supervisors?: Array<{ ref: string; role: string }> } : null;
        const primaries = doc?.supervisors?.filter(r => r.role === 'primary') ?? [];
        // cos-capacity pairs COS (primary) with guardian (healer). Only explicitly paired healers are excluded.
        return owners.filter(id => !(primaries.length === 1 && !primaries[0]!.ref.startsWith(`loop:${id}@`)
          && doc?.supervisors?.some(r => r.role === 'healer' && r.ref.startsWith(`loop:${id}@`)))).length > 1;
      }).map(([g]) => g);
      const guardianDoc = parse(readFileSync(join(REPO, 'graphs', 'loop-agents', 'guardian', 'agent.yaml'), 'utf8')) as { subs?: Array<{ id?: string; absorbs?: readonly string[] }> };
      for (const seed of [ctx.seed, ctx.seed + 1, ctx.seed + 2, ctx.seed + 3, ctx.seed + 4]) {
        const [gone, sub] = DELETED[seed % DELETED.length]!;
        ctx.recorder.event('sup:kpi-owners-shipped', { seed, top: a.top, unownedKpis: a.unownedKpis, dup: a.duplicateOwnerKpis, unownedDetectors: a.unownedDetectors, twice, gone });
        if (a.unownedKpis.length) return fail('unowned-kpis', JSON.stringify(a.unownedKpis));
        if (a.duplicateOwnerKpis.length) return fail('two-owners', JSON.stringify(a.duplicateOwnerKpis));
        if (a.unownedDetectors.length) return fail('unowned-detectors', JSON.stringify(a.detectors.filter(d => !d.ok)));
        if (twice.length) return fail('supervised-twice', JSON.stringify(twice));
        // ⊕ memory-steward ⊕ brd ⊕ gate-desk (GATE-DESK 2b) ⊕ tc/mk/ux-super-agent (COORD-TEMPLATE-MK-UX) ⊕ fed-auditor (COORD-PROBE-30M)
        if (JSON.stringify(a.top) !== '["admin","brd","dsp","fed-auditor","fleet-lead","gate-desk","guardian","heal","judge-butler","memory-steward","mk-super-agent","pr-lead","release-rocket","review-loop","run-doctor","steward-mail","tc-super-agent","train-manager","trigger-steward","ux-super-agent"]') return fail('top-supervisors', JSON.stringify(a.top));
        if (existsSync(join(REPO, 'graphs', 'ops', `${gone}.yaml`))) return fail('deleted', `${gone}.yaml still ships`);
        const subRow = guardianDoc.subs?.find(entry => entry.id === sub);
        if (!subRow || !(subRow.absorbs ?? []).includes(gone)) return fail('absorbed-by', `${gone} not in guardian/${sub} absorbs`);
      }
      return { ok: true };
    },
  },
];
