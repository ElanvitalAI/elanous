#!/usr/bin/env bun
// KD-ELAN-DEMO-SCENARIO door — «Event prep in one go»: one RFP → the event-prep Elan organ (graphs/demo/kd-event-prep/organ.yaml)
// forms, elects its captain, splits the RFP's department units onto one Elan per department lane, and those Elans run
// graphs/demo/kd-event-prep/kd-event-prep.yaml through graph runner v2; the captain aggregates and checks; the organ dissolves.
//   bun scripts/demo-kd-event-prep/run.ts --out <dir>                              live (claude · codex · Higgsfield · Chrome)
//   bun scripts/demo-kd-event-prep/run.ts --out <dir> --dry-run --replay <runDir>   replay a recorded run: no model, no credits
//   … --rfp <file.md> · --no-promo · --publish ssh:gcp1 [--slug kd-elan-demo-run] · --human-edit "<request>" · --els · --json
// The human node (edit-request) waits for the person: type a partial edit request in the terminal (Enter = the Design Elan picks).
// Output: <out>/events.jsonl (the swarm visual's feed) · <out>/{mice,design,admin,promo,package}/ · <out>/run.json
// The organ engine is the shared kit (src/kit/elan-organ organTick via runOrganTick) — the door supplies its facts:
//   units = the graph's department nodes (files = [lane:<lane>] so the fleet-batch split gives one Elan per department),
//   a unit leaves `pending` when its node finishes, the convener (captain Elan) is this live process.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readGraphFile } from '../../src/graph-v2/graph-document.js';
import { join, resolve } from 'node:path';
import { propHandlers } from './booth-prop.js';
import { effectiveInstanceRoot, prodInstanceRoot, treeDerivedRootFor } from '../../src/instance/resolve.js';

if (!process.env.ELANOUS_STATE_DIR && effectiveInstanceRoot() === prodInstanceRoot()) {
  const root = treeDerivedRootFor(process.cwd());
  if (!root) { console.error('kd-event-prep: cannot derive a test universe for this tree — set ELANOUS_STATE_DIR'); process.exit(2); }
  process.env.ELANOUS_STATE_DIR = root;
}
const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(n);
const value = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
if (flag('--help') || flag('-h')) {
  console.log('usage: bun scripts/demo-kd-event-prep/run.ts --out <dir> [--rfp <md>] [--dry-run --replay <runDir>] [--no-promo] [--publish ssh:<host>] [--slug <s>] [--els] [--json]');
  process.exit(0);
}
// codex child: the shared worker defaults to ~/.codex-third-owner — use the host's own codex home when that is absent.
const { homedir } = await import('node:os');
if (!process.env.ORCHESTRATE_CODEX_HOME && !process.env.INVEST_DEMO_CODEX_HOME && !existsSync(join(homedir(), '.codex-third-owner'))) process.env.ORCHESTRATE_CODEX_HOME = join(homedir(), '.codex');

const { runGraph } = await import('../../src/graph-runner/runner.js');
const { parseOrganSpec, runOrganTick, residentStatus } = await import('../../src/kit/elan-organ/index.js');
const H = await import('./handlers.js');
type Lane = import('./handlers.js').Lane;

const stamp = new Date().toISOString().replace(/[-:]/gu, '').slice(0, 13);
const outDir = resolve(value('--out') ?? join(process.env.ELANOUS_STATE_DIR!, 'kd-event-prep', `run-${stamp}`));
mkdirSync(outDir, { recursive: true });
const started = Date.now();
const log = new H.RunLog(outDir, started, flag('--json'));
const rfpPath = resolve(value('--rfp') ?? H.DEFAULT_RFP);
const graphPath = join(H.GRAPH_DIR, 'kd-event-prep.yaml');
const organText = readFileSync(join(H.GRAPH_DIR, 'organ.yaml'), 'utf8');
const parsed = parseOrganSpec(organText);
if (!parsed.spec) { console.error(`organ.yaml refused: ${parsed.errors.join(' · ')}`); process.exit(2); }
const spec = parsed.spec;

// graph nodes → department lanes ⊕ step kind (the graph file is the one place that says which Elan holds which node and how it runs)
type NodeDoc = { node_id: string; kind: string; recipe: string; input?: { lane?: Lane; dept?: string; need?: string; verb?: string; step?: string } };
const graphDoc = readGraphFile(graphPath) as { nodes: NodeDoc[]; edges: Array<{ from: string; map?: Record<string, string>; branches?: Record<string, string[]>; join?: string; warning_branches?: string[] }> };
const nodeMeta = new Map(graphDoc.nodes.filter((n) => n.input?.lane).map((n) => [n.node_id, { ...n.input!, kind: n.kind, recipe: n.recipe }] as const));
const laneOf = (node: string): Lane => (nodeMeta.get(node)?.lane ?? 'captain');
// node kind badges for the visual: step class (llm · llm+tool · code · human · judge · llm-decision) ⊕ runner kind ⊕ fan-out/join
const nodeKinds = {
  steps: [...nodeMeta.values()].reduce<Record<string, number>>((a, m) => { a[m.step ?? 'llm'] = (a[m.step ?? 'llm'] ?? 0) + 1; return a; }, {}),
  runnerKinds: graphDoc.nodes.reduce<Record<string, number>>((a, n) => { a[n.kind] = (a[n.kind] ?? 0) + 1; return a; }, {}),
  recipes: graphDoc.nodes.reduce<Record<string, number>>((a, n) => { const k = n.recipe === 'none' ? 'none' : n.recipe.split(':')[0]!; a[k] = (a[k] ?? 0) + 1; return a; }, {}),
  fanOuts: graphDoc.edges.filter((e) => e.branches).length, joins: graphDoc.edges.filter((e) => e.join).length,
  byNode: Object.fromEntries([...nodeMeta.entries()].map(([id, m]) => [id, `${m.step} · ${m.kind} · ${m.recipe.split(':')[0]}`])),
};
// organ-event@1 view of the same log (organ-events.jsonl) — what the swarm visual replays or follows
const { toOrganEvents } = await import('./organ-events.js');
const depsOf = (id: string): string[] => {
  const direct = graphDoc.edges.filter((e) => Object.values(e.map ?? {}).includes(id) || Object.values(e.branches ?? {}).some((b) => b.includes(id))).map((e) => e.from);
  return [...new Set(direct.flatMap((f) => (nodeMeta.has(f) ? [f] : graphDoc.edges.filter((e) => e.join === f).flatMap((e) => e.branches?.ok ?? []))))];
};
const organNodes = [...nodeMeta.entries()].map(([id, m]) => ({ id, label: m.need ?? id, dept: m.lane!, deps: depsOf(id), tool: m.step ?? 'llm', kind: m.kind, verb: m.verb }));
let organGen = 1;
log.onEmit = (all) => writeFileSync(join(outDir, 'organ-events.jsonl'), `${toOrganEvents(all, { organ: spec.id, gen: organGen, goal: spec.goal, project: 'NURION HomeTech · Smart Home Living Fair 2027 (fictional)', title: spec.title, nodes: organNodes }).map((l) => JSON.stringify(l)).join('\n')}\n`);
// every lane node is an organ unit — the captain's own too, so the organ dissolves only after the package is shared
const units = [...nodeMeta.entries()].map(([id, m]) => ({ id, lane: m.lane!, files: [`lane:${m.lane}`] }));

const hints: string[] = [
  'organ form.source `rfp-intake` has no adapter in src/kit/elan-organ/sources.ts — the door supplies the RFP units as facts (cell ELAN-ORGAN-SOURCE-RFP-INTAKE)',
  'department Elans = organ slots ⊕ Elan-ledger rows ⊕ their own brain calls through the Elanous brain layer (streamLLM · ACP) — not startElan lives (own lease · body · memory); organTick deps.work runs slots one after another, so the door runs ONE work graph (fan-out) and binds its nodes to the slots by lane (cell ELAN-ORGAN-LIVE-STARTELAN)',
  'captain aggregate · consistency · conflict decisions are graph nodes (judge · LLM closed choice), not organ move kinds (cell ELAN-ORGAN-AGGREGATE-CHECK)',
  'the runner has no executor for `kind: decision` (GRAPH-DECISION-NODE parses only) — the captain decision is an LLM node with a closed choice (cell GRAPH-DECISION-NODE-EXEC)',
  'failure exits do not call autopsy@1; the remember unit writes package lessons and the organ writes its dissolution note (cells KD-DEMO-AUTOPSY · KD-DEMO-MEMORY-NODE)',
  'desktop Home «Working now» lists the Elans through the Elan ledger of THIS universe only — run with the desktop daemon\'s universe to see them there; an organ card with Watch is cell DESKTOP-ORGAN-WATCH-VIEW',
];
const humanEdit = value('--human-edit');
if (humanEdit) hints.push(`the person's edit request came from --human-edit (unattended run): «${humanEdit}»`);
const bag: import('./handlers.js').Bag = {
  input: { rfp: rfpPath, out: outDir, fixtures: flag('--dry-run'), ...(value('--replay') ? { replay: resolve(value('--replay')!) } : {}), noPromo: flag('--no-promo'),
    ...(value('--publish') ? { publish: value('--publish') } : {}), ...(value('--slug') ? { publishSlug: value('--slug') } : {}) },
  outDir, log, rfpText: readFileSync(rfpPath, 'utf8'), rfpPath, credits: 0, needs: [], hints, laneOf, brainsUsed: {},
};

// ── the organ (shared engine) ────────────────────────────────────────────────────────────────────────────────────
const stateRoot = process.env.ELANOUS_STATE_DIR!;
const since = new Date().toISOString();
const doneUnits = new Set<string>();
const failedUnits = new Set<string>();
const slotLane = new Map<string, Lane>();
const doneSlots = new Set<string>();
let tickChain: Promise<unknown> = Promise.resolve();
let memoryNote: unknown = null;
// A demo run always starts a fresh organ generation: a previous run's organ that never dissolved (crash · Ctrl-C) is archived.
{
  const { organStatePath, readOrganState } = await import('../../src/kit/elan-organ/index.js');
  const prev = readOrganState(stateRoot, spec.id);
  if (prev?.phase === 'active') {
    const { renameSync } = await import('node:fs');
    const p = organStatePath(stateRoot, spec.id);
    renameSync(p, p.replace(/\.json$/u, `.abandoned-${stamp}.json`));
    hints.push(`organ ${spec.id} g${prev.generation} was still active from an earlier run (no dissolution) — archived before this run`);
  }
}
const doctorUp = residentStatus(stateRoot, 'run-doctor', Date.now(), spec.membersFreshMin);
if (doctorUp === null) hints.push('run-doctor resident not observed in this universe — the organ runs without a doctor (no reap; recorded by the engine as declined)');

// ── the Elan ledger (what desktop Home «Working now» lists · GET /v1/desktop/home ← <universe>/elans/ledger) ─────────
const { createElanLedger } = await import('../../src/loop-agent/v5/elan-ledger.js');
const ledger = createElanLedger(join(effectiveInstanceRoot(), 'elans', 'ledger'), () => new Date());
const holder = `kd-event-prep:${stamp}`;
const ledgerIds = new Map<Lane, string>();
function ledgerClaim(lane: Lane, nodes: readonly string[]): void {
  if (ledgerIds.has(lane)) return;
  const e = H.ELANS[lane];
  const goal = `${e.name} · ${e.deptKo} — ${lane === 'captain' ? 'assign · hand-offs · judge · aggregate the proposal package' : nodes.join(' → ')} (event-prep organ)`;
  const r = ledger.claim({ template: lane === 'captain' ? 'kd-captain' : `kd-${lane}`, area: 'kd-event-prep', goal, owner: 'demo', parent: lane === 'captain' ? null : `organ:${spec.id}`, holder, maxActive: 8, staleMs: 30 * 60_000, reuse: null });
  if (r.ok) { ledgerIds.set(lane, r.row.id); log.emit({ kind: 'signal', lane, note: `Elan instance ${r.row.id} active in the Elan ledger (desktop Home «Working now»)`, data: { elanId: r.row.id } }); }
  else log.emit({ kind: 'signal', lane, note: `Elan ledger claim refused: ${r.refused} — ${r.detail}` });
}
const ledgerStep = (lane: Lane) => { const id = ledgerIds.get(lane); const row = id ? ledger.get(id) : null; if (id && row) ledger.update(id, holder, { steps: row.steps + 1, lastTickAt: new Date().toISOString() }); };
const ledgerEnd = (lane: Lane, verdict: 'done' | 'failed', why: string) => { const id = ledgerIds.get(lane); if (id) ledger.end(id, holder, verdict, why, null, 0); };

function tick(reason: string): Promise<void> {
  const next = tickChain.then(async () => {
    const pending = units.filter((u) => !doneUnits.has(u.id)).map((u) => ({ id: u.id, since, files: u.files }));
    const members: Record<string, 'up' | 'down'> = { convener: 'up', ...(doctorUp ? { doctor: doctorUp } : {}) };
    const r = await runOrganTick(spec, stateRoot, { pending, members, hands: null }, new Date());
    organGen = r.note?.generation ?? (r.state.generation || organGen);
    for (const m of r.moves) {
      const laneOfSlot = m.slot ? slotLane.get(m.slot) : undefined;
      if (m.kind === 'convene') log.emit({ kind: 'organ.formed', lane: 'captain', note: `${spec.id} formed — ${m.why}`, data: { organ: spec.id, units: m.units, reason } });
      else if (m.kind === 'open-channel') log.emit({ kind: 'signal', lane: 'captain', note: `channel open: ${m.why}` });
      else if (m.kind === 'elect') { log.emit({ kind: 'captain.elected', lane: 'captain', note: `Captain Elan elected (${m.by}) — ${m.why}` }); ledgerClaim('captain', []); }
      else if (m.kind === 'split' || m.kind === 'resplit') {
        const lane = units.find((u) => u.id === m.units?.[0])?.lane ?? 'captain';
        slotLane.set(m.slot!, lane);
        const e = H.ELANS[lane];
        if (lane === 'captain') { log.emit({ kind: 'captain.assign', lane: 'captain', note: `Captain Elan keeps ${m.units?.join(', ')} on ${m.slot}`, to: { elan: e.id, node: m.units?.[0] ?? '' }, data: { slot: m.slot, units: m.units, why: m.why } }); continue; }
        log.emit({ kind: 'member.joined', lane, note: `${e.name} joined (${e.deptKo}) on ${m.slot} · brain order ${e.brains.join(' → ')} · nodes ${m.units?.join(', ')}`, data: { slot: m.slot, units: m.units, brains: e.brains, tools: e.tools } });
        log.emit({ kind: 'captain.assign', lane: 'captain', note: `assign ${m.units?.join(', ')} → ${e.name} (${e.deptKo})`, to: { elan: e.id, node: m.units?.[0] ?? '' }, data: { slot: m.slot, units: m.units, why: m.why } });
        ledgerClaim(lane, m.units ?? []);
      } else if (m.kind === 'dissolve') log.emit({ kind: 'organ.dissolved', lane: 'captain', note: `${spec.id} dissolved — ${m.why}` });
      else log.emit({ kind: 'signal', ...(laneOfSlot ? { lane: laneOfSlot } : { lane: 'captain' as Lane }), note: `${m.kind}${m.slot ? ` ${m.slot}` : ''} — ${m.why}`, data: m });
    }
    for (const s of r.state.slots) if (s.status === 'done' && slotLane.has(s.id) && !doneSlots.has(s.id)) {
      doneSlots.add(s.id); const lane = slotLane.get(s.id)!;
      log.emit({ kind: 'member.done', lane, note: `${H.ELANS[lane].name} finished its nodes (${s.units.join(', ')})`, data: { slot: s.id } });
      ledgerEnd(lane, s.units.some((u) => failedUnits.has(u)) ? 'failed' : 'done', `lane ${lane} over`);
    }
    if (r.note) {
      memoryNote = r.note;
      log.emit({ kind: 'memory.saved', lane: 'captain', note: r.note.lesson, artifact: join(stateRoot, 'elan', 'organs', spec.id, 'memory.jsonl'), data: r.note });
      if (ledgerIds.has('captain')) ledgerEnd('captain', 'done', 'organ dissolved');
    }
  });
  tickChain = next.catch((e) => log.emit({ kind: 'signal', lane: 'captain', note: `organ tick failed: ${(e as Error).message}` }));
  return tickChain as Promise<void>;
}

// ── node events: LLM / judge nodes through the handler wrapper · code / human nodes through the runner's lifecycle ───────
const nodeStarted = (node: string) => { const m = nodeMeta.get(node); const lane = laneOf(node);
  log.emit({ kind: 'node.started', lane, node, need: m?.need, note: `${H.ELANS[lane].name} picks up ${node} [${m?.step} · ${m?.kind}] — ${m?.need ?? ''}`, data: { verb: m?.verb, step: m?.step, kind: m?.kind } }); };
const nodeFinished = async (node: string, outcome: string, seconds: number | null, okFlag: boolean) => {
  const lane = laneOf(node);
  log.emit({ kind: 'node.finished', lane, node, note: `${node} → ${outcome}${seconds === null ? '' : ` in ${seconds}s`}`, data: { outcome, seconds, step: nodeMeta.get(node)?.step } });
  ledgerStep(lane);
  if (!okFlag) failedUnits.add(node);
  if (units.some((u) => u.id === node)) { doneUnits.add(node); await tick(`${node} finished`); }
};
let codeEventLines = 0;
function drainCodeEvents(): void {
  const p = join(outDir, 'code-events.jsonl');
  if (!existsSync(p)) return;
  const lines = readFileSync(p, 'utf8').split('\n').filter(Boolean);
  for (const line of lines.slice(codeEventLines)) {
    try {
      const e = JSON.parse(line) as { node: string; kind: 'artifact' | 'signal' | 'need'; artifact?: string; preview?: string; note: string };
      const lane = laneOf(e.node);
      if (e.kind === 'artifact') log.emit({ kind: 'artifact.produced', lane, node: e.node, ...(e.artifact ? { artifact: e.artifact } : {}), ...(e.preview || /\.(png|jpe?g|mp4)$/iu.test(e.artifact ?? '') ? { preview: e.preview ?? e.artifact } : {}), note: e.note, ...(e.artifact?.startsWith('http') ? { data: { url: e.artifact } } : {}) });
      else if (e.kind === 'need') { bag.needs.push(`${e.node}: ${e.note}`); log.emit({ kind: 'need', lane, node: e.node, note: e.note }); }
      else log.emit({ kind: 'signal', lane, node: e.node, note: e.note });
      if (e.artifact?.startsWith('http')) bag.shareUrl = e.artifact;
    } catch { /* a torn line is read next time */ }
  }
  codeEventLines = lines.length;
}
const { bindKdVerbHandlers, kdVerbCodeHandlers } = await import('./verb-handlers.js');
const raw = { ...H.createKdHandlers(bag), ...kdVerbCodeHandlers(bag), ...propHandlers() };
raw['booth-3d-rework'] = raw['booth-3d-layout']!;
const wrapped: Record<string, import('../../src/graph-runner/in-process-registry.js').InProcessHandler> = {};
for (const [name, h] of Object.entries(raw)) {
  wrapped[name] = async (ctx) => {
    nodeStarted(ctx.nodeId);
    const t = Date.now();
    let res: Awaited<ReturnType<typeof h>>;
    try { res = await h(ctx); }
    catch (e) { res = { ok: false, outcome: 'fail', result: { reason: (e as Error).message } }; log.emit({ kind: 'need', lane: laneOf(ctx.nodeId), node: ctx.nodeId, note: `error: ${(e as Error).message.slice(0, 300)}` }); bag.needs.push(`${ctx.nodeId}: ${(e as Error).message.slice(0, 200)}`); }
    drainCodeEvents();
    await nodeFinished(ctx.nodeId, res.outcome ?? (res.ok ? 'ok' : 'fail'), Math.round((Date.now() - t) / 1000), res.ok);
    return res;
  };
}
const inProcessHandlers = bindKdVerbHandlers(wrapped);
const { onGraphNodeLifecycle, onGraphNodeProgress, onGraphRunIdleWake, decideGraphApproval } = await import('../../src/graph-runner/runner.js');
const { parentRunSources } = await import('../demo-invest-orch/parent-run-sources.js');
const lifecycleStarts = new Map<string, number>();
const sources = parentRunSources('kd-event-prep', 'watch-rfp', { onLifecycle: onGraphNodeLifecycle, onProgress: onGraphNodeProgress, onRunEnd: onGraphRunIdleWake });
const stopLifecycle = sources.onLifecycle((ev) => {
  const m = nodeMeta.get(ev.nodeId);
  if (!m || m.recipe.startsWith('handler:') || (m.kind === 'hitl' || m.kind === 'subgraph')) return; // handler nodes report through the wrapper · the human node through the approval loop
  if (ev.phase === 'start') { lifecycleStarts.set(ev.nodeId, Date.now()); nodeStarted(ev.nodeId); }
  if (ev.phase === 'end') {
    drainCodeEvents();
    const t0 = lifecycleStarts.get(ev.nodeId);
    void nodeFinished(ev.nodeId, ev.outcome ?? 'ok', t0 ? Math.round((Date.now() - t0) / 1000) : null, ev.outcome !== 'fail');
  }
});

// ── the human node: the run waits on edit-request; the person types a partial edit (or --human-edit · or Enter = the Elan picks) ──
async function askPerson(question: string): Promise<{ text: string | null; by: string }> {
  if (humanEdit !== undefined) return { text: humanEdit.trim() || null, by: 'instructor (--human-edit)' };
  if (!process.stdin.isTTY) return { text: null, by: 'no terminal — the Design Elan picks' };
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const timer = setTimeout(() => rl.close(), Number(process.env.KD_HUMAN_WAIT_SEC ?? 120) * 1000);
  try { const a = await rl.question(`\n👤 ${question}\n   > `); return { text: a.trim() || null, by: 'instructor' }; }
  catch { return { text: null, by: 'no answer in time — the Design Elan picks' }; }
  finally { clearTimeout(timer); rl.close(); }
}

// ── go ───────────────────────────────────────────────────────────────────────────────────────────────────────────
log.emit({ kind: 'run.started', lane: 'captain', note: `RFP received: ${rfpPath.split('/').pop()} · organ ${spec.id} (${spec.level}) · graph kd-event-prep v2`, artifact: rfpPath, data: { schema: H.EVENTS_SCHEMA, host: (await import('node:os')).hostname(), dryRun: !!bag.input.fixtures, nodeKinds } });
await tick('RFP received');
let elsTab: { stop(): Promise<void> } | undefined;
if (flag('--els')) {
  const { observeGraphInEls } = await import('../release-loop/els-graph-observe.js');
  const { investElsTarget, investElsEnv } = await import('../demo-invest-orch/handlers.js');
  const target = investElsTarget(process.env, value('--els-socket'));
  elsTab = observeGraphInEls({ socketPath: target.socket, env: { ...investElsEnv(process.env, target), ELANOUS_ELS_WS: process.env.ELANOUS_ELS_WS?.trim() || 'kd-demo' },
    sources: parentRunSources('kd-event-prep', 'watch-rfp', { onLifecycle: onGraphNodeLifecycle, onProgress: onGraphNodeProgress, onRunEnd: onGraphRunIdleWake }), log: (l) => console.error(l) });
}
const graphInput = { rfp: rfpPath, out: outDir, fixtures: !!bag.input.fixtures, ...(bag.input.replay ? { replay: bag.input.replay } : {}), ...(bag.input.publish ? { publish: bag.input.publish } : {}), ...(bag.input.publishSlug ? { slug: bag.input.publishSlug } : {}) };
let state = await runGraph(graphPath, { input: graphInput, quiet: true, deps: { inProcessHandlers } });
while (state.status === 'awaiting-approval' && state.pending?.nodeId === 'edit-request') {
  nodeStarted('edit-request');
  const t0 = Date.now();
  const concept = H.loadBag(bag).boothV1;
  if (concept) log.emit({ kind: 'human.needed', lane: 'design', node: 'edit-request', note: 'Design Elan asks the person: which part of the booth image should change?', artifact: concept, preview: concept });
  const answer = concept
    ? await askPerson('Booth concept is ready (design/booth-v1.png). Which part should change? (Enter = the Design Elan picks from the RFP)')
    : { text: null, by: 'no concept image' };
  writeFileSync(join(outDir, 'design', 'edit-request.json'), `${JSON.stringify({ text: answer.text, by: answer.by, at: new Date().toISOString() }, null, 2)}\n`);
  log.emit({ kind: 'human.replied', lane: 'design', node: 'edit-request', note: answer.text ? `«${answer.text}» — ${answer.by}` : `no request — ${answer.by}`, data: answer });
  decideGraphApproval('kd-event-prep', state.runId, answer.text ? 'approved' : 'rejected', answer.by.slice(0, 60));
  await nodeFinished('edit-request', answer.text ? 'approved' : 'rejected', Math.round((Date.now() - t0) / 1000), true);
  state = await runGraph(graphPath, { resumeRunId: state.runId, input: graphInput, quiet: true, deps: { inProcessHandlers } });
}
drainCodeEvents();
stopLifecycle();
await elsTab?.stop();
// every unit is done or failed now — a last tick lets the organ dissolve (or report what is left)
for (const u of units) if (!doneUnits.has(u.id)) {
  // a conditional node the run did not need (resolve-conflicts · booth-3d-rework when every check passed) leaves the board too
  if (!state.nodes.some((n) => n.nodeId === u.id)) log.emit({ kind: 'signal', lane: u.lane, node: u.id, note: `${u.id} not needed this run (conditional path not taken)` });
  doneUnits.add(u.id);
}
await tick('work graph ended');
await tickChain;
for (const lane of ledgerIds.keys()) { const row = ledger.get(ledgerIds.get(lane)!); if (row?.state === 'active') ledgerEnd(lane, state.status === 'done' ? 'done' : 'failed', `run ${state.status}`); }
H.loadBag(bag);
const seconds = Math.round((Date.now() - started) / 100) / 10;
const summary = { status: state.status, graphRunId: state.runId, seconds, outDir, events: log.path, organEvents: join(outDir, 'organ-events.jsonl'), package: bag.packageDir ? join(bag.packageDir, 'index.html') : null,
  share: bag.shareUrl ?? null, credits: bag.credits, needs: bag.needs, hints, nodeKinds, brainsUsed: bag.brainsUsed, organMemory: memoryNote,
  artifacts: { requirements: join(outDir, 'mice', 'requirements.md'), proposal: join(outDir, 'mice', 'proposal-draft.md'), boothV1: bag.boothV1 ?? null, boothV2: bag.boothV2 ?? null,
    app3d: bag.app3d ?? null, shot3d: bag.shot3d ?? null, workbook: bag.sheet?.file ?? null, workbookPreview: bag.sheet?.preview ?? null,
    promo: typeof bag.promo?.mp4 === 'string' ? bag.promo.mp4 : null, promoVertical: typeof bag.promo?.mp4Vertical === 'string' ? bag.promo.mp4Vertical : null, checks: bag.packageDir ? join(bag.packageDir, 'checks.json') : null } };
log.emit({ kind: 'run.finished', lane: 'captain', note: `${state.status} in ${seconds}s · credits ${bag.credits} · needs ${bag.needs.length}`, data: summary });
writeFileSync(join(outDir, 'run.json'), `${JSON.stringify(summary, null, 2)}\n`);
if (flag('--json')) console.log(JSON.stringify(summary));
else console.log(`status ${state.status} · ${seconds}s · credits ${bag.credits}\nevents ${log.path}\npackage ${summary.package ?? '-'}${bag.shareUrl ? `\nshared ${bag.shareUrl}` : ''}${bag.needs.length ? `\nneeds:\n  ${bag.needs.join('\n  ')}` : ''}`);
process.exit(state.status === 'done' ? 0 : 1);
