// kit/elan-organ/live-wiring — the live ports of driveLiveOrgan (ELAN-ORGAN-LIVE-STARTELAN). Everything here is wiring to parts that
// already exist; the decisions live in live.ts · tick.ts · brain.ts · aggregate.ts.
//   door      = src/worker/assign.ts assignWork (one pick · one lease row · door 'door' · via fleet · families = the Elan's brain family)
//               — its fleet backend IS startElan, so the lease row names the Elan (`elan:<id>`) and its brain
//   start     = src/loop-agent/v5/elan-template-run.ts openTemplateElan (the `eln elan run` path: template lint · world · own ledger claim · own
//               memory · workdir contract read from the world · organs on params.model = the brain)
//   artifacts = the Elan run's bodies (<workdir.runDir>/bodies/*/artifacts/*.artifact.json · artifact.ts)
//   brain     = brain.ts over uses.yaml loop-voice ⊕ catalog.yaml ⊕ brains.yaml
//   tick      = store.ts runOrganTick (state · channel · memory · missing-organ rows) · events → events-g<n>.jsonl
//   aggregate = aggregate.ts runAggregate (graph runner · Jev elanDecide)
//   human     = the decision ledger (src/decisions/decision-ledger.ts raiseOnce · one card per organ run ⊕ node ⊕ round) — answered with
//               `eln decisions decide <id> <letter>` (or a TG/PWA tap); the organ reads the recorded choice (ELAN-ORGAN-HUMAN-DECISION)
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { taskMemberFor, type OrganSpec } from './spec.js';
import { elanRunDir, loadElanWorkdirPolicy } from '../../worker/workdir-contract.js';
import type { LiveArtifact, LiveElanHandle, LiveElanRequest, LiveOrganDeps, LiveUnit } from './live.js';
import { elanBrain, liveRouteLookup, loadBrainFamilies } from './brain.js';
import { inFederation, isOrganTrouble, ORGAN_RECORDED_ONLY } from './blocked-route.js';
import { appendOrganEvent, organDir, readOrganEvents, readOrganState, runOrganTick, markBlockedNotified } from './store.js';
import { parseArtifactEnvelope, readArtifactEnvelopes } from './artifact.js';
import type { OrganAskPort } from './ask-desk.js';
import type { RaisedOrganDecision } from './events.js';
import { hitlPolicy, tierRef } from '../../work-canvas/hitl.js';
import { fitsScqa } from '../../decisions/decision-ledger.js';

function raisedDecision(entry: Pick<import('../../decisions/decision-ledger.js').DecisionEntry, 'id' | 'options'>): RaisedOrganDecision {
  return { id: entry.id, options: entry.options.map(({ key, label }) => ({ key, label })) };
}

export function recoveredSlotTerminated(row: import('../../loop-agent/v5/elan-ledger.js').ElanRow | undefined, host: string, alive: (pid: number) => boolean): boolean {
  if (!row) return false;
  if (row.holderPid && row.holderHost === host && !alive(row.holderPid)) return true;
  return row.state !== 'active' && !!row.endedAt && !/^(orphan|cleanse):/u.test(row.reason ?? '');
}

/** Every envelope the Elan's bodies wrote (each body's artifacts dir under the run dir). Refused files are logged, never dropped silently. */
export function runArtifacts(runDir: string | null | undefined, log?: (event: string, data: Record<string, unknown>) => void): LiveArtifact[] {
  if (!runDir) return [];
  const bodies = join(runDir, 'bodies');
  if (!existsSync(bodies)) return [];
  const out: LiveArtifact[] = [];
  for (const b of readdirSync(bodies)) {
    const r = readArtifactEnvelopes(join(bodies, b, 'artifacts'));
    out.push(...r.envelopes);
    for (const x of r.refused) log?.('elan.organ.artifact-refused', { file: x.file, errors: x.errors });
  }
  return out;
}

/** The organ's one decision path to the person (ELAN-ORGAN-ASK-DEDUPE): one decision-ledger card per question key (raiseOnce on the
 *  key's ref — a second raiser gets the same card) · the person answers with `eln decisions decide <id> a|b` (a = approve · b = reject)
 *  · a withdrawn card = rejected. The answer's actor kind is carried on the organ event (`by`). */
export function decisionAskPort(organ: string, log: (event: string, data: Record<string, unknown>) => void, ledger?: Pick<import('../../decisions/decision-ledger.js').DecisionLedger, 'raiseOnce' | 'list'>): OrganAskPort {
  let l = ledger ?? null;
  const open = async (): Promise<Pick<import('../../decisions/decision-ledger.js').DecisionLedger, 'raiseOnce' | 'list'>> => {
    if (l) return l;
    const { DecisionLedger } = await import('../../decisions/decision-ledger.js');
    const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
    l = new DecisionLedger({ stateDir: effectiveInstanceRoot() });
    return l;
  };
  return {
    async raise(a) {
      const ref = `elan-organ-ask:${a.key}`;
      const { defaultOptions, defaultChoice } = hitlPolicy().ask;
      const entry = (await open()).raiseOnce({ title: `${organ} — ${a.card}`.slice(0, 120), category: 'scope',
        scqa: { s: `기관 ${organ} 의 ${a.role} 엘란(${a.elan})이 ${a.node} 카드에서 멈췄다.`, c: `${a.card} — 같은 질문을 가진 다른 부서도 이 한 카드의 답을 기다린다.` },
        options: defaultOptions.map(({ key, label }) => ({ key, label,
          consequence: key === 'a' ? 'All waiting departments continue' : 'All waiting departments stop at the approval gate' })),
        recommendation: { skipped: true, reason: '사람 판단' }, raisedBy: { agent: `organ:${organ}` }, refs: [ref] }, ref);
      log('elan.organ.ask-raised', { organ, key: a.key, decision: entry.id });
      return { ...raisedDecision(entry), default: defaultChoice };
    },
    async answer(id) {
      const e = (await open()).list({ status: 'all' }).find(x => x.id === id);
      if (!e) return null;
      if (e.status === 'withdrawn') return { answer: 'rejected', by: 'withdrawn' };
      if (e.status !== 'decided' || (e.choice !== 'a' && e.choice !== 'b')) return null;
      return { answer: e.choice === 'a' ? 'approved' : 'rejected', by: e.decidedBy?.kind ?? 'unknown' };
    },
  };
}

/** The Elan request's work items and done-when from the units it was handed (deduplicated · in unit order). */
export function unitWork(units: readonly LiveUnit[]): { readonly items: string[]; readonly doneWhen: string[] } {
  return { items: [...new Set(units.flatMap(u => u.items ?? []))], doneWhen: [...new Set(units.flatMap(u => u.doneWhen ?? []))] };
}

/** DESKTOP-PROJECT-CONTEXT — the live organ's receptor read: index the project's context now, then read it (null = no project). */
export async function organContextReading(cwd: string, goal: string, organ: string): Promise<import('./live.js').OrganContextReading | null> {
  const { organProjectContext, getProjectContextReceptor } = await import('../../project/project-context.js');
  const receptor = getProjectContextReceptor();
  const project = receptor.projectForFolder(cwd);
  if (!project) return null;
  try { await receptor.prepare(project.id); } catch { /* the read below uses what is indexed */ }
  const r = organProjectContext(cwd, goal, organ, receptor);
  return r ? { projectId: r.projectId, projectName: r.projectName, files: r.files, evidence: r.evidence, block: r.block } : null;
}

/** The goal an Elan starts with: its unit goal ⊕ the project context its organ read from the world (unchanged when there is none). */
export function elanGoalWithContext(goal: string, context: string | undefined): string {
  return context ? `${goal}\n\n${context}` : goal;
}

const cardLine = (text: string): string => {
  if (fitsScqa(text)) return text;
  const flat = Array.from(text.replace(/[.!?。！？]+(?=\s|$)/gu, ' ·').replace(/\s+/gu, ' ').trim());
  return flat.length > 240 ? `${flat.slice(0, 239).join('')}…` : flat.join(''); // not-policy: the length one line of a card holds
};

/** Raise one durable owner card for a question of the organ about its result. */
export function raiseOrganHumanDecision(decisions: Pick<import('../../decisions/decision-ledger.js').DecisionLedger, 'raiseOnce'>,
  q: import('./live.js').OrganHumanAsk, runStamp: string) {
  const options = q.choices.map((c, i) => ({ key: String.fromCharCode(97 + i), label: c.label, consequence: c.consequence }));
  const ref = `organ-human:${q.organ}:${runStamp}:g${q.gen}:${q.node}:${q.round}`;
  // A long reason is cut to what a card holds: a refused card would be asked for again at every tick.
  const entry = decisions.raiseOnce({ title: q.title, category: 'scope', scqa: { s: cardLine(q.situation), c: cardLine(q.problem) }, options,
    recommendation: { skipped: true, reason: 'the owner judges the package' }, raisedBy: { agent: `organ:${q.organ}` },
    // Its own trouble stays on the Work board; only the question about the result rings a phone.
    refs: [ref, ...(isOrganTrouble(q.node) ? [tierRef('delegated')] : []), ...(q.parts ?? [])] }, ref);
  return { entry, options };
}

/** The live organ's `start`: open the template Elan with its unit work and the project context the organ read. `open` = the real
 *  openTemplateElan (src/loop-agent/v5/elan-template-run.ts) — a sim passes a stub to see exactly what an Elan is started with. */
export function templateElanStart(open: (template: string, req: import('../../loop-agent/v5/elan-life.js').ElanRequest, o: { model?: string | null; cwd?: string; part?: Pick<LiveElanRequest, 'role' | 'upstream'>; approval?: import('../../loop-agent/v5/elan-life.js').ApprovalPort }) => ReturnType<typeof import('../../loop-agent/v5/elan-template-run.js').openTemplateElan>,
  owner: string, cwd: string | undefined, log: (event: string, data: Record<string, unknown>) => void): LiveOrganDeps['start'] {
  return async (req) => {
    // the units' own work items and done-when (a land repair unit = its PR number ⊕ probe:pr-ready) — a template whose task block names
    // no done-when (land-repair-task: «the caller names it») would otherwise refuse every part (12-06 live flip)
    const { items, doneWhen } = unitWork(req.units);
    const opened = await open(req.template, { goal: elanGoalWithContext(req.goal, req.context), doneWhen, ...(items.length ? { items } : {}), owner, parent: `${owner}:${req.lease}`, area: { role: req.role }, hints: [], lane: req.lane }, { model: req.brain.model, part: { role: req.role, upstream: req.upstream }, ...(cwd ? { cwd } : {}), ...(req.approval ? { approval: req.approval } : {}) });
    if ('refused' in opened) return opened;
    const h = opened.handle;
    return { elan: h.id, host: h.host, stop: (why: string) => h.stop(why),
      done: h.done.then(r => ({ verdict: r.verdict, reason: r.reason, artifacts: runArtifacts(r.workdir?.runDir, log) })) };
  };
}

export function captainChooser(door: Pick<import('../brain-door/live.js').BrainDoor, 'policy' | 'ask'>,
  host: string): import('./brain.js').BrainChooser {
  const { catalogCandidate } = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
  return (steps) => {
    const { policy, errors } = door.policy();
    if (!policy) return { refused: `brain-door.yaml: ${errors.join(' · ')}`, skipped: [] };
    const candidates = steps.map(id => catalogCandidate(policy, id)).filter((c): c is NonNullable<typeof c> => !!c);
    const choice = door.ask({ role: 'elan', host, candidates });
    const skipped = choice.skipped.map(x => ({ route: x.id, why: x.why }));
    if (!choice.ok) return { refused: choice.refused, skipped };
    const why = choice.account ? choice.why.replace(`${choice.provider}:${choice.account}`, choice.provider) : choice.why;
    return { route: choice.id, why, skipped };
  };
}

export async function memberAutopsy(root: string, reason: string): Promise<string> {
  const { runGraph } = await import('../../graph-runner/runner.js');
  const death = { kind: 'run-died', cls: reason === 'pod-died' || reason === 'pod-vanished' ? reason : null, text: reason };
  const state = await runGraph(join(import.meta.dir, '../../../graphs/units/autopsy.yaml'), {
    input: { ask: 'Classify member failure', context: { death }, prior: {} }, deps: { root }, quiet: true,
  });
  return state.path.at(-1) ?? 'needs-human';
}

/** Inspect the current holder only; missing or unreadable ledgers do not prove expiry. */
export function captainFleetExpired(parts: import('../../worker/assign.js').DoorParts, owner: string, key: (lease: string) => string): NonNullable<LiveOrganDeps['door']['expired']> {
  return (lease, body, now) => {
    const { goalCell } = require('../../worker/assign.js') as typeof import('../../worker/assign.js');
    const { activeLease, workerOwnershipKey } = require('../../nexus/cell-writer-lease.js') as typeof import('../../nexus/cell-writer-lease.js');
    const cell = goalCell(key(lease));
    if (!parts.store.readStrict) return false;
    const rows = parts.store.readStrict();
    const held = activeLease(rows, cell.version, cell.id, now.getTime(), Infinity);
    return !!held && workerOwnershipKey(held.seat) === workerOwnershipKey(owner) && held.assignment?.worker === body
      && !activeLease(rows, cell.version, cell.id, now.getTime(), parts.silenceMin);
  };
}

/** Commit only the placement acknowledged by the fleet backend. */
export function captainFleetOpen(parts: import('../../worker/assign.js').DoorParts, owner: string,
  key: (lease: string) => string, host: string): LiveOrganDeps['door']['open'] {
  return async (need, brain, start) => {
    const { assignWork } = await import('../../worker/assign.js');
    let handle: LiveElanHandle | null = null; let busy = false; let permanent = false;
    const r = await assignWork({ target: { goal: need.units?.join(' · ') ?? need.lease, key: key(need.lease) }, door: 'door', via: 'fleet', families: [brain.family], owner }, {
      policy: parts.policy, leases: parts.store, silenceMin: parts.silenceMin, census: () => null, now: parts.now,
      backends: { fleet: async () => {
        const h = await start();
        if ('refused' in h) { busy = h.busy === true; permanent = h.permanent === true; return { ok: false, detail: h.refused }; }
        handle = h;
        return { ok: true, model: brain.model, host: h.host === undefined ? host : h.host, worker: h.body ?? `elan:${h.elan}`, detail: `${brain.route} (${brain.channel}) → ${brain.model}` };
      } },
    });
    if (!r.ok || !handle) return { refused: r.ok ? 'the door answered no Elan' : `${r.why}: ${r.detail}`, ...(busy ? { busy: true } : {}), ...(permanent ? { permanent: true } : {}) };
    return { body: r.worker, host: r.host, handle };
  };
}

export function captainFleetDoor(parts: import('../../worker/assign.js').DoorParts, owner: string,
  key: (lease: string) => string, host: string, organId: string): LiveOrganDeps['door'] {
  const { goalCell } = require('../../worker/assign.js') as typeof import('../../worker/assign.js');
  const { foldLeases, releaseLease } = require('../../nexus/cell-writer-lease.js') as typeof import('../../nexus/cell-writer-lease.js');
  return {
    open: captainFleetOpen(parts, owner, key, host),
    expired: captainFleetExpired(parts, owner, key),
    release(_organ, lease, previousBody) {
      const current = goalCell(key(lease));
      if (previousBody) {
        for (const row of foldLeases(parts.store.read()).values()) {
          if (!row.endedAt && row.version === current.version && row.cell.startsWith(`goal:organ:${organId}:`)
            && row.cell.endsWith(`:${lease}`) && row.assignment?.worker === previousBody) {
            releaseLease(parts.store, { version: row.version, cell: row.cell, seat: owner, nowMs: parts.now() });
          }
        }
      } else releaseLease(parts.store, { version: current.version, cell: current.id, seat: owner, nowMs: parts.now() });
    },
  };
}

export async function liveOrganDeps(spec: OrganSpec, stateRoot: string, opts: { readonly cwd?: string; readonly print?: (line: string) => void; readonly unionMembers?: import('./union-members.js').UnionMemberPorts;
  /** Does this PC belong to a federation (default: is there a federation.yaml)? */ readonly federation?: boolean; /** where a mail about a part goes (default: the mail store) */ readonly mail?: import('./blocked-route.js').BlockedAskPorts['mail'] } = {}): Promise<LiveOrganDeps> {
  const { liveAssignParts } = await import('../../worker/assign.js');
  const { openTemplateElan } = await import('../../loop-agent/v5/elan-template-run.js');
  const { lintAgentDir } = await import('../../loop-agent/v3/agent-yaml.js');
  const { loopVoicePolicy } = await import('../../loop-agent/role-llm.js');
  const { elanDecide } = await import('../elan-resident/decide.js');
  const { runAggregate } = await import('./aggregate-package.js');
  const { DecisionLedger } = await import('../../decisions/decision-ledger.js');
  const { createElanLedger, pidAlive } = await import('../../loop-agent/v5/elan-ledger.js');
  const { hostname } = await import('node:os');
  const elanLedger = createElanLedger(join(stateRoot, 'elans', 'ledger'), () => new Date());
  const decisions = new DecisionLedger({ stateDir: stateRoot });
  const federation = opts.federation ?? inFederation((await import('../../org/org-map.js')).orgFilePath());
  const runStamp = new Date().toISOString().replace(/[^0-9]/gu, '').slice(0, 14);
  const letterOf = new Map<string, Map<string, string>>(); // decision id → letter → the organ's choice key
  const parts = liveAssignParts();
  if (!parts.policy) throw new Error('worker-fleet.yaml assign policy is missing — the assignment door cannot open');
  const policy = parts.policy;
  const voice = loopVoicePolicy(); const routes = liveRouteLookup(); const families = loadBrainFamilies();
  const templateBrain = new Map<string, string | null>();
  const brainOfTemplate = (t: string): string | null => {
    if (!templateBrain.has(t)) {
      // the repo's template or the organ pack's own (ELAN-ORGAN-PLUGIN-PACK)
      const { elanTemplateDir } = require('../../loop-agent/v5/elan-template-run.js') as typeof import('../../loop-agent/v5/elan-template-run.js');
      const lint = lintAgentDir(elanTemplateDir(t), {});
      templateBrain.set(t, lint.compiled?.brain ?? null);
    }
    return templateBrain.get(t)!;
  };
  const owner = `organ:${spec.id}`;
  // GUARDIAN-BRAIN-ROUTER: the brain each Elan thinks with is the guardian door's choice over its grade's steps (sign-in on this host ·
  // window · rotation · failure holds) — the organ no longer probes brains on its own; every Elan end is reported back to it.
  const { catalogCandidate, liveBrainDoor, thisHost } = await import('../brain-door/live.js');
  const door = liveBrainDoor(); const host = thisHost();
  const chooser = captainChooser(door, host);
  // ELAN-STAGE-LIVE-RUN: a slot's lease names this driver run — a stopped driver's leases (never released) wait out their silence on
  // their own key, and the next run's slot-1… is not refused «lease-held» by them (12-06 run 5: 7 refusals in 2 ticks)
  const key = (lease: string): string => `organ:${spec.id}:${runStamp}:${lease}`;
  const troubleRoute = (): import('./blocked-route.js').BlockedRoute => {
    const { ORGAN_BLOCKED_KIND } = require('./blocked-route.js') as typeof import('./blocked-route.js');
    const r = (require('../decision-routing/index.js') as typeof import('../decision-routing/index.js')).routeDecisionLive({ kind: ORGAN_BLOCKED_KIND, from: owner, fallback: 'OP' });
    return { to: r.to, dueMin: r.dueMin, tier: r.tier };
  };
  const troubleMail: import('./blocked-route.js').BlockedAskPorts['mail'] = opts.mail ?? ((to, ref, body) => {
    try {
      const live = require('../incident/live.js') as typeof import('../incident/live.js');
      const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const store = m.openMsgStore(m.defaultMsgStorePath());
      try { return live.postIncidentMail(store, { from: owner, key: ref, to, body, meta: { actionRequired: true } }).id; }
      finally { try { (store as { close(): void }).close(); } catch { /* closed */ } }
    } catch (e) { log('elan.organ.blocked-mail-failed', { organ: spec.id, to, why: e instanceof Error ? e.message : String(e) }); return null; }
  });
  const worldBlockedAsk = (q: import('./live.js').OrganHumanAsk): { readonly id: string } | { readonly delegated: string } | { readonly refused: string } => {
    const { askWorldBlocked, ORGAN_BLOCKED_KIND } = require('./blocked-route.js') as typeof import('./blocked-route.js');
    const choices = q.choices.map((c, i) => ({ key: String.fromCharCode(97 + i), label: c.label, consequence: c.consequence }));
    return askWorldBlocked(q, {
      statePath: join(organDir(stateRoot, spec.id), 'blocked-asks.json'),
      route: troubleRoute,
      cardStatus: (id) => decisions.list({ status: 'all' }).find(x => x.id === id)?.status ?? null,
      mail: troubleMail,
      raiseCard: (ref) => {
        try {
          const e = decisions.raiseOnce({ title: q.title, category: 'scope', scqa: { s: q.situation, c: q.problem }, options: choices,
            recommendation: { skipped: true, reason: 'the owner did not clear the refusal within its deadline' }, raisedBy: { agent: owner },
            refs: [ref, `decision-kind:${ORGAN_BLOCKED_KIND}`] }, ref);
          opts.print?.(`decision ${e.id} — ${q.title}: ${choices.map(o => `${o.key}=${o.label}`).join(' · ')}  (answer: eln decisions decide ${e.id} <letter> …)`);
          return { id: e.id };
        } catch (e) { return { refused: e instanceof Error ? e.message : String(e) }; }
      },
      now: () => Date.now(),
      log,
    });
  };
  const log = (event: string, data: Record<string, unknown>): void => { try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('loops.elan', event, data); } catch { /* logging never blocks */ } };
  const { organSignalRouter, defaultWeaveSignalDirs, replayOrganSignals, recordedOrganLines } = await import('../../loops/weave-organ-trigger.js');
  const routeOrganSignal = organSignalRouter({ targetDirs: defaultWeaveSignalDirs(stateRoot), registryRoot: stateRoot, stateRoot },
    (event, why) => log('elan.organ.signal-route-failed', { organ: spec.id, type: event.type, why: why.slice(0, 200) }));
  // a driver that stopped before its routes finished: every recorded line of every generation is routed again (registry dedupe ·
  // a line already delivered answers duplicate)
  try {
    await replayOrganSignals(routeOrganSignal, recordedOrganLines(stateRoot, spec.id));
  } catch (e) { log('elan.organ.signal-replay-failed', { organ: spec.id, why: String(e).slice(0, 200) }); }
  return {
    door: captainFleetDoor({ policy, store: parts.store, silenceMin: parts.silenceMin, now: Date.now }, owner, key, host, spec.id),
    autopsy: reason => memberAutopsy(stateRoot, reason),
    start: opts.unionMembers ? (await import('./union-members.js')).unionMemberStart(opts.unionMembers) : await (await import('./captain-code.js')).liveCaptainCodeStart(
      templateElanStart(openTemplateElan, owner, opts.cwd, log), opts.cwd ?? process.cwd(), host),
    brainOf: (need) => elanBrain({ member: need.brain ?? null, template: need.template ? brainOfTemplate(need.template) : null, agent: need.template ?? spec.id }, voice, routes, families, new Set(), chooser),
    brainReport: (brain, result) => {
      const c = door.policy().policy ? catalogCandidate(door.policy().policy!, brain.route) : null;
      if (!c) return null;
      const r = door.report({ host, candidate: { id: c.id, provider: c.provider, account: c.accounts.length === 1 ? c.accounts[0]! : null }, result, consumer: `${owner}:${brain.route}`, fromBody: true });
      if (r.class === 'ok') return null;
      // the hold the door put on it now (null = the class holds nothing · e.g. a task failure, not a brain one)
      return door.holdNow(host, c.provider, c.accounts.length === 1 ? c.accounts[0]! : '*');
    },
    human: {
      ask(q) {
        if (!federation && isOrganTrouble(q.node)) {
          log('elan.organ.trouble-recorded', { organ: q.organ, gen: q.gen, node: q.node, why: q.problem.slice(0, 200) });
          return { delegated: ORGAN_RECORDED_ONLY };
        }
        if (q.node.startsWith('unit-blocked:')) return (require('./blocked-route.js') as typeof import('./blocked-route.js')).tellUnitFailed(q, { route: troubleRoute, mail: troubleMail });
        // ORGAN-BLOCKED-ROUTE: «the world refuses a part» is an operational failure — its owner (decision-routing.yaml
        // organ-part-refused → RUN-DOCTOR) hears it once per reason across runs; a card only when the owner's deadline passes
        if (q.node === 'world-blocked') {
          try {
            const result = worldBlockedAsk(q);
            if (!('id' in result)) return result;
            const entry = decisions.list({ status: 'all' }).find(e => e.id === result.id);
            if (!entry) return { refused: `Decision ${result.id} could not be read` };
            letterOf.set(entry.id, new Map(entry.options.map((o, i) => [o.key, q.choices[i]!.key])));
            return raisedDecision(entry);
          } catch (e) { return { refused: e instanceof Error ? e.message : String(e) }; }
        }
        try {
          const { entry: e, options } = raiseOrganHumanDecision(decisions, q, runStamp);
          letterOf.set(e.id, new Map(options.map((o, i) => [o.key, q.choices[i]!.key])));
          opts.print?.(`decision ${e.id} — ${q.title}: ${options.map(o => `${o.key}=${o.label}`).join(' · ')}  (answer: eln decisions decide ${e.id} <letter> …)`);
          return raisedDecision(e);
        } catch (e) { return { refused: e instanceof Error ? e.message : String(e) }; }
      },
      answer(id) {
        const e = decisions.list({ status: 'decided' }).find(x => x.id === id);
        if (!e?.choice) return null;
        const by = e.decidedBy?.kind === 'auto' ? `auto:${e.decidedBy.agent} (${e.decidedBy.delegation})` : e.decidedBy?.kind === 'human' ? `human${e.decidedBy.via ? `:${e.decidedBy.via}` : ''}` : e.decidedBy?.kind ?? 'unknown';
        return { choice: letterOf.get(id)?.get(e.choice) ?? e.choice, by };
      },
    },
    ask: decisionAskPort(spec.id, log),
    tick: (facts, now, deps) => runOrganTick(spec, stateRoot, facts, now, deps, deps.ownerGeneration, deps.ownerPhase),
    decide: (i) => elanDecide(i),
    aggregate: (i) => runAggregate({ ...i, root: organDir(stateRoot, spec.id), decide: (d) => elanDecide(d) }),
    // DESKTOP-PROJECT-CONTEXT — the organ names only its working folder; the project registered for it answers (no hint)
    context: () => organContextReading(opts.cwd ?? process.cwd(), spec.goal, spec.id),
    recoverState: () => readOrganState(stateRoot, spec.id),
    recoverOutputs: (generation, slots) => {
      const result: Record<string, LiveArtifact[]> = {};
      const recorded = new Set<string>();
      const artifactKey = (slot: string, artifact: LiveArtifact): string => JSON.stringify([slot, artifact.id, artifact.version, artifact.path]);
      for (const event of readOrganEvents(stateRoot, spec.id, generation)) {
        if (event.type !== 'artifact.produced' || typeof event.slot !== 'string' || !slots.includes(event.slot) || typeof event.dept !== 'string' || !event.envelope) continue;
        const parsed = parseArtifactEnvelope(JSON.stringify(event.envelope));
        if ('envelope' in parsed) { (result[event.dept] ??= []).push(parsed.envelope); recorded.add(artifactKey(event.slot, parsed.envelope)); }
      }
      const state = readOrganState(stateRoot, spec.id);
      if (state?.generation === generation) for (const slot of state.slots) {
        if (!slots.includes(slot.id) || !slot.body?.startsWith('elan:')) continue;
        const id = slot.body.slice(5);
        const role = taskMemberFor(spec, slot.role).role;
        const artifacts = runArtifacts(elanRunDir(stateRoot, id, loadElanWorkdirPolicy()), log);
        for (const artifact of artifacts) {
          const key = artifactKey(slot.id, artifact);
          if (recorded.has(key)) continue;
          recorded.add(key);
          (result[role] ??= []).push({ ...artifact, producedBy: { ...artifact.producedBy, elan: id, role } });
        }
      }
      return result;
    },
    markBlockedNotified: (generation, unit, decision) => markBlockedNotified(stateRoot, spec.id, generation, unit, decision),
    recoverSlots: () => {
      const state = readOrganState(stateRoot, spec.id);
      if (!state || state.phase !== 'active') return [];
      const rows = elanLedger.list();
      const events = readOrganEvents(stateRoot, spec.id, state.generation);
      return state.slots.filter(slot => slot.status === 'running').map(slot => {
        const bodyId = slot.body?.replace(/^(?:elan|subagent|child-harness|hand-tab):/u, '');
        const row = bodyId ? rows.find(r => r.parent === `organ:${spec.id}:${slot.id}` && r.id === bodyId) : undefined;
        const end = [...events].reverse().find(e => e.slot === slot.id && (e.type === 'node.done' || e.type === 'node.failed'));
        const unionBody = /^(?:subagent|child-harness|hand-tab):/u.test(slot.body ?? '');
        if (!recoveredSlotTerminated(row, hostname(), pidAlive) && !(unionBody && end)) return { slot: slot.id, units: slot.units, status: 'running' as const, reason: 'unobservable: prior member termination' };
        const status = (end?.type === 'node.done' || (!end && row?.verdict === 'done')) ? 'done' as const : 'failed' as const;
        const reason = typeof end?.note === 'string' ? end.note : row?.reason ?? 'unobservable: prior member outcome';
        return { slot: slot.id, units: slot.units, status, reason };
      });
    },
    eventCursor: (generation) => Math.max(0, ...readOrganEvents(stateRoot, spec.id, generation).map(e => typeof e.seq === 'number' ? e.seq : 0)),
    emit: (line) => {
      appendOrganEvent(stateRoot, line); opts.print?.(`${line.seq} ${line.type}${line.say ? ` — ${line.say}` : ''}`);
      // WEAVE-ORGAN-SIGNAL-TRIGGER: `organ:<id>.<type>` → the weaves that declared it (deduped by the trigger registry · never blocks the tick)
      void routeOrganSignal(line as unknown as Parameters<typeof routeOrganSignal>[0]).catch((e) => log('elan.organ.signal-route-failed', { organ: spec.id, type: line.type, why: String(e).slice(0, 200) }));
    },
    now: () => new Date(),
    sleep: (ms) => new Promise(r => setTimeout(r, ms)),
    log,
  };
}
