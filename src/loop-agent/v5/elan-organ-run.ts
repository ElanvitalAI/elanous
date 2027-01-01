import { existsSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { core, elanTemplateDir, REPO } from './elan-template-run.js';

export async function selectLiveOrganGeneration(stateRoot: string, id: string, mission: { line?: string; resume?: boolean; supersedeStaleOnly?: boolean }, now: Date, stop: import('../../kit/elan-organ/store.js').OrganGenerationStop,
  selectedOwner?: Omit<import('../../kit/elan-organ/tick.js').OrganGenerationOwner, 'runId'> & { runId?: string }) {
  const { selectOrganGeneration } = await import('../../kit/elan-organ/store.js');
  return selectOrganGeneration(stateRoot, id, mission.resume === true || !mission.line, now, stop, undefined, mission.supersedeStaleOnly, selectedOwner);
}

export function requestExpiredOrganStops(moves: readonly import('../../kit/elan-organ/tick.js').OrganMove[], request: (id: string, reason: string) => unknown): void {
  for (const move of moves) if (move.kind === 'stop' && move.body?.startsWith('elan:')) request(move.body.slice('elan:'.length), move.why);
}

/** Apply stop/kill moves after the board commit; the returned moves feed the driver's organ events. */
export async function applyExpiredOrganMoves(
  moves: readonly import('../../kit/elan-organ/tick.js').OrganMove[],
  organ: string, ledger: import('./elan-ledger.js').ElanLedger,
  policy: import('../../kit/elan-organ/retry.js').OrganRetryPolicy['stop'],
): Promise<import('../../kit/elan-organ/tick.js').OrganMove[]> {
  const { pidAlive } = await import('./elan-ledger.js');
  const host = hostname();
  requestExpiredOrganStops(moves, (id, reason) => ledger.requestStop(id, reason));
  return Promise.all(moves.map(async move => {
    if (move.kind !== 'kill' || !move.body?.startsWith('elan:') || !move.slot) return move;
    const id = move.body.slice('elan:'.length);
    const report = (reason: string) => ({ ...move, why: `${id}: ${reason} — ${move.why}` });
    const row = ledger.get(id);
    if (!row || row.parent !== `organ:${organ}:${move.slot}`) return report('kill skipped, slot ledger row missing');
    if (row.state !== 'active') return report('already ended');
    if (row.holderHost !== host) return report(`kill skipped, holder host ${row.holderHost ?? 'unknown'} is not local`);
    const { holder, holderPid: pid } = row;
    if (!holder || !pid || !Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return report('kill skipped, no dedicated holder PID');
    const stillHeld = () => {
      const current = ledger.get(id);
      return current?.state === 'active' && current.holder === holder && current.holderPid === pid && current.holderHost === host;
    };
    const signal = (name: NodeJS.Signals): void => {
      try { process.kill(pid, name); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e; }
    };
    try {
      if (pidAlive(pid)) {
        signal('SIGTERM');
        await Bun.sleep(policy.killWaitMs);
        if (!stillHeld()) return report('holder ended or changed after SIGTERM');
        if (pidAlive(pid)) {
          signal('SIGKILL');
          await Bun.sleep(policy.killWaitMs);
          if (pidAlive(pid)) return report('holder still observable after SIGKILL');
        }
      }
      const ended = ledger.end(id, holder, 'failed', `forced stop: ${move.why}`, null, 0);
      return report(ended ? 'holder exited and ledger ended' : 'holder exited, ledger end not recorded by this tick');
    } catch (e) {
      const detail = (e instanceof Error ? e.message : String(e)).split('\n')[0];
      return report(`kill failed: ${detail}`);
    }
  }));
}

/** One configured catalog turn for an organ captain or its read-only browser member. */
export async function organCaptainVoice(profileOpt: string | undefined, organ: string) {
  const cd = await import('../../kit/elan-organ/captain-decompose.js');
  const { getUserConfig } = await import('../../user-config.js');
  const { liveRoleLlmDeps } = await import('../role-llm.js');
  const { catalogRoute } = await import('../../kit/resource-facts/llm-catalog.js');
  const policy = cd.loadCaptainPolicy();
  const cfg = getUserConfig() as { llm?: { provider?: string }; providers?: Record<string, unknown> };
  const configured = [...new Set([cfg.llm?.provider ?? '', ...Object.keys(cfg.providers ?? {})].filter(Boolean))];
  const profile = cd.pickProfile(profileOpt, configured, policy);
  const p = policy.profiles[profile]!;
  const deps = liveRoleLlmDeps();
  const { catalogCandidate, liveBrainDoor } = await import('../../kit/brain-door/index.js');
  const { captainBrainTurn } = await import('../../kit/elan-organ/captain-brain.js');
  const door = liveBrainDoor();
  return { policy, profile, members: p.members, async complete(system: string, user: string, signal?: AbortSignal) {
    const doorPolicy = door.policy();
    if (!doorPolicy.policy) throw new Error(`captain brain policy invalid: ${doorPolicy.errors.join(' · ')}`);
    const candidates = p.captain.map(step => {
      const candidate = catalogCandidate(doorPolicy.policy!, step.route);
      if (!candidate) throw new Error(`unknown captain route: ${step.route}`);
      return candidate;
    });
    // A turn that the person stopped is no failure of a brain, and no other brain is tried.
    const asked: Pick<typeof door, 'ask' | 'report'> = signal ? {
      ask: (request) => { signal.throwIfAborted(); return door.ask(request); },
      report: (...said) => signal.aborted ? { class: 'ok', resetAt: null } : door.report(...said) } : door;
    return captainBrainTurn(asked, candidates, `elan-captain:${organ}`, async choice => {
      const route = catalogRoute(choice.id);
      const provider = deps.provider(route.provider, route.modelId);
      if (!provider) throw new Error(`${choice.id}: provider unavailable`);
      const text = await deps.stream([{ role: 'system', content: system }, { role: 'user', content: user }],
        { provider, model: route.modelId, maxTokens: policy.maxTokens, timeoutMs: policy.timeoutMs, signal: AbortSignal.any([AbortSignal.timeout(policy.timeoutMs), ...(signal ? [signal] : [])]), usageRole: 'coordinator', usageSite: `elan-captain:${organ}` });
      return { text, model: `${choice.id} (${route.provider}/${route.modelId})` };
    });
  } };
}

async function runBrowserSwarmCli(ask: string | undefined, json: boolean, profile?: string, instance?: string): Promise<number> {
  if (!ask?.trim()) {
    console.error('eln elan organs --run browser-swarm requires --mission <comparison>');
    return 2;
  }
  try {
    const { liveStateRoot } = await import('../live.js');
    const { runBrowserSwarm } = await import('../../kit/elan-organ/browser-swarm.js');
    const { desktopBrowserSwarmPorts } = await import('../../kit/elan-organ/browser-swarm-desktop.js');
    const voice = await organCaptainVoice(profile, 'browser-swarm');
    const ports = desktopBrowserSwarmPorts(ask, async (system, user) => (await voice.complete(system, user)).text, instance);
    const card = await runBrowserSwarm({ ask, root: liveStateRoot(), ...ports, onStep: step => console.error(step) });
    console.log(json ? JSON.stringify(card) : card.markdown);
    return 0;
  } catch (e) {
    console.error(`eln elan organs --run browser-swarm: ${(e as Error).message}`);
    return 1;
  }
}

export interface LiveOrganMission {
  folder?: string;
  project?: string;
  line?: string;
  context?: string;
  profile?: string;
  resume?: boolean;
  stageRef?: string;
  supersedeStaleOnly?: boolean;
  /** The run as the chat that started it knows it. Its stop ends the captain's turn and every Elan (src/kit/team-run/run.ts). */
  team?: import('../../kit/team-run/run.js').TeamRun;
  onReport?: (report: Record<string, unknown>) => void;
}

export interface LiveOrganPorts {
  now?: () => Date;
  implementWorld?: import('../../kit/elan-implement/live.js').ElanImplementWorld;
  repairSource?: import('../../kit/elan-organ/form-source.js').LandRepairFormDeps;
  stateRoot?: string;
  load?: typeof import('../../kit/elan-organ/spec.js').loadOrgans;
  decompose?: typeof captainDecompose;
  /** Override only the external captain brain; decomposition and validation remain on the real path. */
  captainVoice?: typeof organCaptainVoice;
  deps?: typeof import('../../kit/elan-organ/live-wiring.js').liveOrganDeps;
  post?: import('../../kit/elan-organ/mission-folder.js').StageFeedPorts['post'];
}

/** `eln elan organs --run <id> [--units <file>] [--json]` — one live organ from its units to dissolution (kit/elan-organ live.ts).
 *  No --units = the organ forms its units from its own form.source (form-source.ts · ORGANS-LIVE-FROM-SOURCE · graphs/triggers/
 *  land-repair-organ.yaml runs it on the HQ) — fewer than units_at_least = no run. Every run writes <organ>/last-run.json. */
export async function runLiveOrganCli(id: string, unitsFile: string | undefined, maxTicksOpt: number | null, json = false, mission: LiveOrganMission = {}, ports: LiveOrganPorts = {}): Promise<number> {
  const { liveStateRoot } = await import('../live.js');
  const { loadOrgans, driveLiveOrgan, formLandRepairUnits, landLedgerRefusedRows, organMaxTicks, readAttempts, readTried, recordStartedUnits, repairLaneTouched, writeLastRun } = await import('../../kit/elan-organ/index.js');
  const { liveOrganDeps } = await import('../../kit/elan-organ/live-wiring.js');
  const stateRoot = ports.stateRoot ?? liveStateRoot();
  const clock = ports.now ?? (() => new Date());
  const startedAt = clock().toISOString();
  let implementation: Record<string, unknown> | undefined;
  const out = (report: Record<string, unknown>): void => {
    const full = { organ: id, at: startedAt, endedAt: clock().toISOString(), ...(implementation ? { implementation } : {}), ...report };
    try { writeLastRun(stateRoot, id, full); } catch (e) { console.error(`eln elan organs --run: last-run.json: ${(e as Error).message}`); }
    if (mission.onReport) mission.onReport(full);
    else if (json) console.log(JSON.stringify(full));
  };
  const fail = (code: number, error: string): number => { console.error(`eln elan organs --run: ${error}`); out({ outcome: 'error', error }); return code; };
  const organ = (ports.load ?? loadOrgans)().find(x => x.name === id);
  if (!organ?.spec) return fail(1, organ ? `organ ${id} refused — ${organ.errors.join(' · ')}` : `no organ ${id}`);
  if (organ.spec.level !== 'live') return fail(1, `organ ${id} is level ${organ.spec.level} — only a live organ starts Elans`);
  let units: import('../../kit/elan-organ/live.js').LiveUnit[];
  const heads = new Map<string, string>(); // unit id → the head it was formed on (formed.jsonl)
  let formed: Pick<import('../../kit/elan-organ/form-source.js').FormedUnits, 'reason' | 'skipped' | 'adopted'> | null = null;
  // the repo the land graph works on (config land.graph.repo ⊕ the HQ clone) — the trigger runs from the installed package dir, not a
  // checkout, and a code Elan's body needs one (openTemplateElan refuses a plain folder)
  const repo = unitsFile || mission.line ? { root: null, slug: null } : (await import('../../land-graph/land-repo.js')).liveLandRepo();
  // ELAN-CAPTAIN-DECOMPOSE: a mission line → the captain's one turn (profile brains · the project folder's facts, cited) → units
  let spec = organ.spec;
  const stagedUnitError = (planned: readonly (typeof units)[number][]): string | null => {
    if (!spec.members.some(m => m.after?.length)) return null;
    for (const member of spec.members) {
      if (member.kind !== 'task') continue;
      const count = planned.filter(unit => unit.role === member.role).length;
      if (count !== 1) return `staged organ requires exactly one unit per task role: ${member.role} has ${count}`;
    }
    return null;
  };
  let decomposed: Record<string, unknown> | null = null;
  const { readOrganState: readPreviousOrgan } = await import('../../kit/elan-organ/store.js');
  const previous = mission.resume ? readPreviousOrgan(stateRoot, id) : null;
  if (previous?.phase === 'active' && previous.liveUnits?.length) {
    units = [...previous.liveUnits];
  } else if (mission.line) {
    const d = await (ports.decompose ?? captainDecompose)(stateRoot, organ.spec, mission.line, mission.context ?? null, mission.profile ?? 'auto', json, ports.captainVoice, mission.team);
    if (mission.team?.signal.aborted) return fail(1, (await import('../../kit/elan-organ/events.js')).STOPPED_BY_CHAT);
    if ('error' in d) return fail(2, d.error);
    units = d.units as typeof units; spec = d.spec; decomposed = d.record;
    const error = stagedUnitError(units);
    if (error) return fail(2, error);
    // --max-ticks 0 = the captain's plan only (no Elan starts): the units and their cites, then stop
    if (maxTicksOpt === 0) { (json ? console.error : console.log)(JSON.stringify({ units, cites: d.record.cites, refused: d.record.refused }, null, 1)); out({ outcome: 'ok', formed: false, plan: d.record }); return 0; }
  } else if (unitsFile) {
    // an explicit profile maps the members' brains for a units-file run too (codex-only = the person's only subscription)
    if (mission.profile && mission.profile !== 'auto') {
      const cd = await import('../../kit/elan-organ/captain-decompose.js');
      const p = cd.loadCaptainPolicy().profiles[mission.profile];
      if (!p) return fail(2, `no captain profile ${mission.profile}`);
      spec = { ...spec, members: spec.members.map(m => (m.kind === 'task' && m.brain && p.members[m.brain] ? { ...m, brain: p.members[m.brain]! } : m)) } as typeof spec;
    }
    if (!existsSync(unitsFile)) return fail(2, `--units ${unitsFile}: no such file`);
    try { units = JSON.parse(readFileSync(unitsFile, 'utf8')) as typeof units; } catch (e) { return fail(2, `${unitsFile}: ${(e as Error).message}`); }
    if (!Array.isArray(units) || units.some(u => typeof u?.id !== 'string' || typeof u?.goal !== 'string')) return fail(2, 'every unit needs id and goal');
    const error = stagedUnitError(units);
    if (error) return fail(2, error);
  } else {
    if (organ.spec.form.source !== 'land-ledger-refused') return fail(2, `organ ${id}: form.source ${organ.spec.form.source} has no unit former — pass --units <file>`);
    const { pregateGreenDir, findPregateReceipt } = await import('../../commitment/pregate-receipt-dir.js');
    const { repairPrReader } = await import('../../kit/elan-organ/repair-pr.js');
    const green = pregateGreenDir();
    const { loadRepairCellPolicy } = await import('../../land-graph/repair-cell.js');
    const { readBoardPointer } = await import('../../ops-dashboard/current-version.js');
    const { listChecklist } = await import('../../release-loop/checklist.js');
    const { readLedger } = await import('../../kit/fleet-conductor/graph-nodes.js');
    const { existingLandRepair } = await import('../../kit/fleet-conductor/external-goal.js');
    let repairPolicy: ReturnType<typeof loadRepairCellPolicy>;
    const cells = new Map<string, import('../../kit/fleet-conductor/external-goal.js').RepairCellActivity>();
    try {
      repairPolicy = loadRepairCellPolicy();
      const version = ports.repairSource ? null : readBoardPointer();
      if (version) {
        const board = listChecklist(version);
        const owners = new Map(board.items.filter(item => item.id.startsWith(repairPolicy.cell.idPrefix))
          .map(item => [item.id, item.owner]));
        for (const id of owners.keys()) cells.set(id, {});
        for (const event of board.history) {
          const activity = cells.get(event.id);
          if (!activity) continue;
          const owner = owners.get(event.id);
          if (event.field === 'claim' || event.field === 'owner' || event.field === 'remove' || event.field === 'add') {
            cells.set(event.id, (event.field === 'claim' || event.field === 'owner') && owner && event.to === owner
              ? { claimedAt: event.at } : {});
          } else if ((event.field === 'evidence' || event.field === 'evidence.add') && activity.claimedAt &&
              event.by === owner && typeof event.to === 'string' && event.to.trim() && event.to !== event.from) {
            cells.set(event.id, { ...activity, evidenceAt: event.at });
          }
        }
      }
    } catch (e) {
      return fail(1, `repair ownership unreadable: ${String(e)}`);
    }
    const prefix = repairPolicy.cell.idPrefix;
    const goals = readLedger({ dir: join(stateRoot, 'loop-agents', 'fleet-conductor') }).goals;
    const now = clock();
    const repairProgressMin = organ.spec.form.repairProgressMin;
    const f = await formLandRepairUnits(organ.spec, now, ports.repairSource ?? {
      needsNewHead: (cls) => repairPolicy.reviewClasses?.includes(cls) ?? false,
      existingRepair: (pr, head, current) => existingLandRepair(cells, goals, prefix, pr, head, {
        now, windowMin: repairProgressMin, headCommittedAt: current.headCommittedAt,
      }),
      idleRepair: (pr) => cells.has(`${prefix}${pr}`) ? `${prefix}${pr}` : undefined,
      rows: () => landLedgerRefusedRows(stateRoot),
      laneTouched: (since) => repairLaneTouched(stateRoot, since),
      tried: () => readTried(stateRoot, id),
      attempts: () => readAttempts(stateRoot, id),
      greenReceipt: (pr, head) => findPregateReceipt(green, pr, head),
      pr: repairPrReader(stateRoot, repo, pr => !!cells.get(`${prefix}${pr}`)?.claimedAt),
    });
    formed = { reason: f.reason, skipped: f.skipped, adopted: f.adopted };
    console.error(`${id}: ${f.form ? 'forms' : 'no run'} — ${f.reason}${f.skipped.length ? ` · skipped ${f.skipped.map(x => `#${x.pr} (${x.why})`).join(' · ')}` : ''}${f.adopted.length ? ` · ${f.adopted.map(x => `#${x.pr} (${x.why})`).join(' · ')}` : ''}`);
    let remaining = [...f.units];
    if (id === 'land-repair') {
      const { liveElanImplementWorld, runElanImplementTick } = await import('../../kit/elan-implement/live.js');
      const { loadElanImplementPolicy } = await import('../../kit/elan-implement/index.js');
      const policy = loadElanImplementPolicy();
      const actor = spec.members.find(m => m.role === 'convener' && m.kind === 'resident');
      if (!actor?.agent) return fail(1, 'No repair convener');
      const name = actor.agent.toUpperCase();
      const world = ports.implementWorld ?? await liveElanImplementWorld(stateRoot, name);
      const eligible = new Map((f.form ? f.units : []).map(u => [Number(u.id), u.head]));
      const tick = await runElanImplementTick(stateRoot, name, world, policy, eligible);
      const leases = tick.state.leases.map(({ pr, run, body }) => ({ pr, run, body }));
      implementation = { runId: tick.runId, status: tick.status, lines: tick.lines, leases };
      if (tick.status === 'failed' || (tick.status === 'unmeasured' && f.form)) return fail(1, tick.lines.join(' · '));
      // A board repair belongs to the shared DSP lease graph, including retries after a refused door.
      remaining = remaining.filter(u => !leases.some(l => l.pr === Number(u.id)) && !f.adopted.some(a => a.pr === Number(u.id)));
      if (f.form && remaining.length) return fail(1, `Waiting to remeasure unleased repair units: ${remaining.map(u => u.id).join(', ')}`);
      if (f.form && !remaining.length) {
        out({ outcome: 'ok', formed: true, ...formed, units: f.units.map(u => u.id) });
        return 0;
      }
    }
    if (!f.form) { out({ outcome: f.unreadable ? 'fail' : 'ok', formed: false, ...formed, units: f.units.map(u => u.id) }); return f.unreadable ? 1 : 0; }
    units = remaining;
    for (const u of f.units) heads.set(u.id, u.head);
  }
  const cwd = mission.context ? resolve(mission.context) : mission.stageRef ? mission.folder : (!unitsFile ? repo.root ?? undefined : undefined);
  const deps = await (ports.deps ?? liveOrganDeps)(spec, stateRoot, { ...(cwd ? { cwd } : {}), print: (l) => (json ? console.error : console.log)(l) });
  const { processBirthId } = await import('../../self-dev/run-store.js');
  const start = processBirthId(process.pid);
  const owner = { pid: process.pid, host: hostname(), ...(start ? { start } : {}) };
  {
    const { confirmOrganSlotStopped, organOwnerGone, STALE_ORGAN_OWNER } = await import('../../kit/elan-organ/store.js');
    const { ledger } = await core(stateRoot, process.cwd());
    try {
      const selected = await selectLiveOrganGeneration(stateRoot, id, mission, clock(), (slot, state, reason) => {
        let rows = ledger.list();
        const owner = state.generationOwner;
        if (reason === STALE_ORGAN_OWNER && owner && organOwnerGone(owner)) {
          const row = rows.find(r => r.parent === `organ:${id}:${slot.id}` && `elan:${r.id}` === slot.body);
          if (row?.state === 'active' && row.holder && row.holderPid === owner.pid && row.holderHost === owner.host) {
            ledger.end(row.id, row.holder, 'failed', reason, null, 0);
            rows = ledger.list();
          }
        }
        confirmOrganSlotStopped(slot, id, rows, (elan, why) => ledger.requestStop(elan, why), reason);
        deps.door.release(id, slot.id, slot.body ?? undefined);
      }, { ...owner, ...(mission.stageRef ? { runId: mission.stageRef } : {}) });
      if (selected) (json ? console.error : console.log)(`${selected.seq} ${selected.type} — ${selected.say}`);
    } catch (e) { return fail(1, e instanceof Error ? e.message : String(e)); }
  }
  // ELAN-STAGE-LIVE-RUN: the run is a mission the stage shows — the daemon feed (the chat's Elan stage · the Work board) ⊕ with
  // --folder the copilot's contract: artifacts land in the folder and each unit's checks (units[].checks · CopilotCheck) run on it
  const mf = await missionWiring(id, units, mission, json, decomposed, ports.post);
  if ('error' in mf) return fail(2, mf.error);
  const { ledger: stopLedger } = await core(stateRoot, process.cwd());
  const { loadOrganRetryPolicy } = await import('../../kit/elan-organ/retry.js');
  const { stop: stopPolicy } = loadOrganRetryPolicy();
  const packFolder = organ.source.startsWith('plugin:') ? resolve(organ.dir, '../../../..') : undefined;
  const tracked: typeof deps = { ...deps, emit: mf.wrap(recordStartedUnits(stateRoot, id, heads, deps.emit)),
    ...(packFolder ? { start: async (req: import('../../kit/elan-organ/live.js').LiveElanRequest) => {
      const department = resolve(elanTemplateDir(req.template));
      const knowhow = join(department, 'knowhow.md');
      const instructions = existsSync(knowhow) ? readFileSync(knowhow, 'utf8') : '';
      return deps.start(instructions ? { ...req, goal: `${req.goal}\n\nProduct policies folder: ${join(REPO, 'graphs', 'policies')}\n\nDepartment instructions:\n${instructions}` } : req);
    } } : {}),
    tick: async (facts, now, ports) => {
      const generation = (ports.ownerGeneration ?? 0) + (ports.ownerPhase === 'active' ? 0 : 1);
      const result = await deps.tick({ ...facts, generationOwner: { ...owner, runId: mission.stageRef ?? `${id}/g${generation}` } }, now, ports);
      return { ...result, moves: await applyExpiredOrganMoves(result.moves, id, stopLedger, stopPolicy) };
    },
  };
  const tickEveryMs = 15_000;
  // the organ's own wall budget bounds the drive (organ.yaml budget.wall_min) — a fixed tick count would end it early
  const graceMs = stopPolicy.graceSeconds * 1000; // not-policy: unit conversion
  // organMaxTicks covers wall expiry. Poll strictly past grace, then observe termination.
  const shutdownTicks = Math.floor(graceMs / tickEveryMs) + 2;
  const maxTicks = organMaxTicks(spec, tickEveryMs, maxTicksOpt)
    + (maxTicksOpt !== null && Number.isFinite(maxTicksOpt) && maxTicksOpt > 0 ? 0 : shutdownTicks);
  const r = await driveLiveOrgan({ spec, units, maxTicks, tickEveryMs,
    ...(formed ? { sourceFormation: formed.reason } : {}),
    ...(mission.supersedeStaleOnly ? { startDormant: true } : {}),
    ...(mission.folder ? { missionFolder: resolve(mission.folder) } : {}),
    ...(packFolder ? { packFolder } : {}),
    ...(mission.team ? { team: mission.team } : {}),
  }, tracked);
  const settled = await mf.settle();
  const aggregate = r.aggregates.at(-1);
  const line = `${id}: ${r.dissolved ? `dissolved · ${r.note?.reason}` : `not dissolved after ${r.ticks} ticks`} · Elans ${r.elans.map(e => `${e.role}=${e.elan}@${e.brain.route}:${e.end}`).join(' ')} · package ${r.aggregates.at(-1)?.outcome ?? '-'} · ${r.delivered ? 'delivered' : 'not delivered'}`;
  (json ? console.error : console.log)(line + settled.line);
  out({ outcome: r.delivered ? 'ok' : 'fail', formed: true, ...settled.report, ...(mission.onReport && aggregate ? { package: { title: aggregate.package.title, outcome: aggregate.outcome, checks: aggregate.checks } } : {}), ...formed, units: units.map(u => u.id),
    dissolved: r.dissolved, delivered: r.delivered, dissolveReason: r.note?.reason ?? null, ticks: r.ticks,
    elans: r.elans.map(e => ({ lease: e.lease, role: e.role, elan: e.elan, route: e.brain.route, end: e.end })), released: r.released.length });
  return r.delivered ? 0 : 1;
}

/** ELAN-CAPTAIN-DECOMPOSE — the captain's one turn: profile brains (graphs/policies/elan-captain.yaml · catalog models) over the
 *  mission line ⊕ the organ's task members ⊕ the project folder's facts → checked units ⊕ cites. The record is written to
 *  <organ>/decompositions/<stamp>.json and rides the organ line `captain.decomposed`. Under codex-only the members' brains are
 *  mapped to codex routes too (the person's only subscription). */
async function captainDecompose(stateRoot: string, spec0: import('../../kit/elan-organ/spec.js').OrganSpec, line: string, contextDir: string | null, profileOpt: string, json: boolean, voiceOf: typeof organCaptainVoice = organCaptainVoice, team?: LiveOrganMission['team']):
  Promise<{ error: string } | { units: import('../../kit/elan-organ/captain-decompose.js').DecomposedUnit[]; spec: import('../../kit/elan-organ/spec.js').OrganSpec; record: Record<string, unknown> }> {
  const cd = await import('../../kit/elan-organ/captain-decompose.js');
  const { parseCheck } = await import('../../copilot/goal.js');
  const { organDir } = await import('../../kit/elan-organ/store.js');
  const { lintAgentDir } = await import('../v3/agent-yaml.js');
  let voice: Awaited<ReturnType<typeof organCaptainVoice>>;
  try { voice = await voiceOf(profileOpt, spec0.id); } catch (e) { return { error: (e as Error).message }; }
  const { policy, profile, members } = voice;
  const spec = Object.keys(members).length
    ? { ...spec0, members: spec0.members.map(m => (m.kind === 'task' && m.brain && members[m.brain] ? { ...m, brain: members[m.brain]! } : m)) } as typeof spec0
    : spec0;
  const context = contextDir ? cd.projectContext(resolve(contextDir), policy, line) : [];
  const prompt = cd.decomposePrompt(line, spec, context, policy);
  let turn: Awaited<ReturnType<typeof voice.complete>>;
  let thinking = true;
  team?.add({ id: `captain:${spec0.id}`, name: 'Captain', running: () => thinking, stop() { /* its turn hears the run's own signal */ } });
  try { turn = await voice.complete(prompt.system, prompt.user, team?.signal); } catch (e) { return { error: (e as Error).message }; }
  finally { thinking = false; }
  const { text, model, tried } = turn;
  const deliverableOf = (role: string): string => {
    const t = spec.members.find(m => m.role === role)?.template;
    try { return t ? lintAgentDir(elanTemplateDir(t), {}).compiled?.task?.organs.deliverable ?? 'code' : 'code'; } catch { return 'code'; }
  };
  const d = cd.parseDecomposition(text, spec, context, policy, deliverableOf, parseCheck);
  const record = { profile, model, tried, mission: line, context: contextDir, contextSections: context.map(c => ({ file: c.file, sections: c.sections ?? [], ...(c.fallbackReason ? { fallbackReason: c.fallbackReason } : {}) })), units: d.units.map(u => ({ id: u.id, role: u.role, title: u.title })), cites: cd.citedLines(d.cites, context),
    refusedCites: d.refusedCites, refused: d.refused, why: d.why, members: spec.members.filter(m => m.kind === 'task').map(m => ({ role: m.role, brain: m.brain ?? null })) };
  try {
    const dir = join(organDir(stateRoot, spec.id), 'decompositions');
    require('node:fs').mkdirSync(dir, { recursive: true });
    require('node:fs').writeFileSync(join(dir, `${new Date().toISOString().replace(/[^0-9]/gu, '').slice(0, 14)}.json`), `${JSON.stringify({ ...record, units: d.units, raw: text.slice(0, 20000) }, null, 1)}\n`);
  } catch { /* the organ line still carries the record */ }
  (json ? console.error : console.log)(`${spec.id}: captain (${profile} · ${model}) → ${d.units.length} unit(s) · cites ${d.cites.length}${d.refused.length ? ` · refused ${d.refused.join(' · ')}` : ''}`);
  if (!d.units.length) return { error: `the captain gave no valid unit — ${d.refused.join(' · ')}` };
  return { units: d.units, spec, record };
}

/** ELAN-STAGE-LIVE-RUN — a person's steer / stop to an Elan of an organ is an organ line too: the recording gets it and the chat's
 *  stage pulses from the person into that Elan's tile (the tile id is the Elan id · its slot = the row's parent `organ:<id>:<slot>`). Best effort — the note
 *  itself already reached the Elan's ledger; a missing daemon only means the stage does not draw it. */
export async function organPersonLine(stateRoot: string, row: { id: string; owner: string; parent: string | null }, from: string, kind: 'steer' | 'stop', text: string): Promise<void> {
  const m = /^organ:([a-z0-9][a-z0-9._-]*)$/u.exec(row.owner);
  if (!m) return;
  const organ = m[1]!;
  const slot = row.parent?.startsWith(`${row.owner}:`) ? row.parent.slice(row.owner.length + 1) : row.id;
  try {
    const { readOrganState, readOrganEvents, appendOrganEvent } = await import('../../kit/elan-organ/store.js');
    const gen = readOrganState(stateRoot, organ)?.generation ?? 1;
    const seq = (readOrganEvents(stateRoot, organ, gen).at(-1)?.seq as number | undefined) ?? 0;
    const line = { v: 1 as const, seq: seq + 1, at: new Date().toISOString(), organ, gen, type: 'signal.sent', from: 'person', who: from, to: row.id, slot, elan: row.id, kind, text,
      say: kind === 'steer' ? `${from} steers ${row.id}: ${text}` : `${from} stops ${row.id}: ${text}` };
    appendOrganEvent(stateRoot, line);
    const { localNexusBaseUrl } = await import('../../nexus/local-endpoint.js');
    const { ensureAuthToken } = await import('../../auth/acp-token.js');
    const base = localNexusBaseUrl();
    if (base) await fetch(`${base}/v1/organs/${encodeURIComponent(organ)}/events`, { method: 'POST',
      headers: { authorization: `Bearer ${ensureAuthToken().token}`, 'content-type': 'application/json' }, body: JSON.stringify({ events: [line] }) });
  } catch (e) { console.error(`(the stage did not get this ${kind}: ${(e as Error).message})`); }
}

/** ELAN-STAGE-LIVE-RUN — the emit wrapper of one live run: the daemon feed (always, when a daemon runs here) ⊕ the mission folder
 *  and the units' copilot checks (only with --folder). Units carry `checks` in the copilot's shape (src/copilot/event-schema.ts). */
async function missionWiring(id: string, units: readonly { id: string }[], mission: LiveOrganMission, json: boolean, decomposed: Record<string, unknown> | null = null, post?: LiveOrganPorts['post']): Promise<
  { error: string } | { wrap: <L extends { type: string; at: string; seq: number; organ: string; gen: number; [k: string]: unknown }>(emit: (l: L) => void) => (l: L) => void;
    settle: () => Promise<{ line: string; report: Record<string, unknown> }> }> {
  const { missionEmit, stageFeed } = await import('../../kit/elan-organ/mission-folder.js');
  const { localNexusBaseUrl } = await import('../../nexus/local-endpoint.js');
  const { ensureAuthToken } = await import('../../auth/acp-token.js');
  const { debug } = await import('../../debug/log.js');
  const log = (event: string, data: Record<string, unknown>): void => { try { debug.log('loops.elan', event, data); } catch { /* never blocks */ } };
  const folder = mission.folder ? resolve(mission.folder) : null;
  const project = mission.project ?? (mission.stageRef ? undefined : id);
  const base = localNexusBaseUrl();
  const { readOrganState } = await import('../../kit/elan-organ/store.js');
  const { liveStateRoot } = await import('../live.js');
  const resumed = readOrganState(liveStateRoot(), id)?.phase === 'active';
  const feed = base || post ? stageFeed(mission.stageRef ?? id, { ...(project ? { project } : {}), ...(folder ? { root: folder } : {}), ...(mission.team?.chat ? { chat: mission.team.chat } : {}) }, {
    log,
    post: post ?? (async (organ, body) => {
      const res = await fetch(`${base}/v1/organs/${encodeURIComponent(organ)}/events`, { method: 'POST',
        headers: { authorization: `Bearer ${ensureAuthToken().token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) log('elan-stage.feed-refused', { organ, status: res.status, body: (await res.text()).slice(0, 200) });
      return res.ok;
    }),
  }, !resumed) : null;
  if (!feed) (json ? console.error : console.log)(`${id}: no local Nexus — the stage will not show this run (the recording still has every line)`);
  let checks: { unit: string; checks: import('../../copilot/event-schema.js').CopilotCheck[] }[] = [];
  if (folder) {
    const { parseCheck, unsafePath } = await import('../../copilot/goal.js');
    for (const u of units as readonly { id: string; checks?: unknown }[]) {
      const raw = Array.isArray(u.checks) ? u.checks : [];
      const parsed = raw.map((c, i) => parseCheck(c, i));
      if (parsed.some(c => !c)) return { error: `unit ${u.id}: a check is not a copilot check (file · command · judge)` };
      const list = (parsed as import('../../copilot/event-schema.js').CopilotCheck[]).map(c => ({ ...c, id: `${u.id}.${c.id}` }));
      if (list.some(c => (c.kind === 'file' && unsafePath(c.path)) || (c.kind === 'judge' && c.paths.some(unsafePath)))) return { error: `unit ${u.id}: a check path leaves the folder` };
      if (list.length) checks.push({ unit: u.id, checks: list });
    }
  } else checks = [];
  let wrapper: { settle: () => Promise<{ results: readonly { check: string; ok: boolean; detail: string }[]; copied: readonly string[] }> } | null = null;
  return {
    wrap(emit) {
      // the captain's decomposition (ELAN-CAPTAIN-DECOMPOSE) is the organ's line right after goal.received
      let said = false;
      const sayDecomposed = (l: { type: string; seq: number; organ: string; gen: number; at: string }, out: (x: typeof l) => void): void => {
        if (said || !decomposed || l.type !== 'goal.received') return;
        said = true;
        out({ v: 1, seq: l.seq, at: l.at, organ: l.organ, gen: l.gen, type: 'captain.decomposed', say: `The captain split the mission into ${(decomposed.units as unknown[] | undefined)?.length ?? 0} unit(s).`, ...decomposed } as unknown as typeof l);
      };
      if (!folder) return (l) => { emit(l); feed?.push(l); sayDecomposed(l, (x) => { emit(x as typeof l); feed?.push(x); }); };
      const run = async (check: import('../../copilot/event-schema.js').CopilotCheck, dir: string) => {
        const { runCheck } = await import('../../copilot/graph.js');
        const { loadCopilotPolicy } = await import('../../copilot/goal.js');
        const { folderSnapshot, folderReadText, folderRunCommand } = await import('../../copilot/folder.js');
        const policy = loadCopilotPolicy();
        return runCheck(check, dir, { policy, snapshot: (w: string) => folderSnapshot(w, policy), readText: folderReadText, runCommand: folderRunCommand,
          llm: async () => { throw new Error('judge checks are not run by the organ yet — use file or command checks'); } } as unknown as Parameters<typeof runCheck>[2]);
      };
      const m = missionEmit(emit, { folder, checks, runCheck: run, feed, log });
      wrapper = m;
      return (l) => { m.emit(l); sayDecomposed(l, (x) => { emit(x as typeof l); feed?.push(x); }); };
    },
    async settle() {
      const s = wrapper ? await wrapper.settle() : { results: [], copied: [] };
      if (!wrapper) await feed?.flush();
      const total = checks.reduce((n, c) => n + c.checks.length, 0);
      const passed = s.results.filter(r => r.ok).length;
      const failed = s.results.filter(r => !r.ok).map(r => r.check);
      return { line: folder ? ` · checks ${passed}/${total}${failed.length ? ` (red: ${failed.join(', ')})` : ''} · folder ${folder}` : '',
        report: folder ? { folder, checks: { total, passed, red: failed, results: s.results }, copied: s.copied } : {} };
    },
  };
}

export function registerElanOrganCommands(elan: Command): void {
  elan.command('organs')
    .description('ELAN-ORGANS: declared organs (graphs/loop-agents/_organs — goal-scoped clusters of Elans) · members · verbs · phase · captain · last memory note')
    .option('--organ <id>', 'Only this organ')
    .option('--tick', 'Trigger the named live organ work graph (--organ <id>)')
    .option('--json', 'JSON rows')
    .option('--run <id>', 'ELAN-ORGAN-LIVE-STARTELAN: run one live organ to dissolution on the units of --units — real task Elans through the assignment door (prints organ-event@1 lines · recording = <state>/elan/organs/<id>/events-g<n>.jsonl)')
    .option('--resume', 'With --run: explicitly continue the active generation')
    .option('--units <file>', 'With --run: a JSON array of {id, role, goal, files?, items?, doneWhen?} — absent = the organ forms its units from its own form.source (threshold · window · budget from organ.yaml)')
    .option('--max-ticks <n>', 'With --run: tick limit (default: the organ\'s wall budget ÷ the tick period)')
    .option('--folder <dir>', 'With --run: the mission folder — artifacts are copied here and each unit\'s checks (units[].checks · copilot file/command checks) run on it')
    .option('--project <id>', 'With --run: the project the chat\'s Elan stage blooms for (default: the organ id)')
    .option('--mission <line>', 'With --run: one mission line — the captain decomposes it into units (graphs/policies/elan-captain.yaml) instead of --units')
    .option('--context <dir>', 'With --mission: the project folder the captain reads (its CONTEXT-INDEX.md and the files it links) and cites')
    .option('--profile <name>', 'With --mission: the captain/member brains (hq · codex-only · auto = codex-only when the only configured provider is Codex) · with --units: the member brains only')
    .option('--instance <id>', 'With --run browser-swarm: the desktop bridge discovery file to use')
    .action(async (o: { instance?: string; organ?: string; tick?: boolean; json?: boolean; run?: string; units?: string; maxTicks?: string; folder?: string; project?: string; mission?: string; context?: string; profile?: string; resume?: boolean }) => {
      if (o.run === 'browser-swarm') { process.exitCode = await runBrowserSwarmCli(o.mission, o.json === true, o.profile, o.instance); return; }
      if (o.run) { process.exitCode = await runLiveOrganCli(o.run, o.units, o.maxTicks ? Number(o.maxTicks) : null, o.json === true, { ...(o.folder ? { folder: o.folder } : {}), ...(o.project ? { project: o.project } : {}), ...(o.mission ? { line: o.mission } : {}), ...(o.context ? { context: o.context } : {}), ...(o.profile ? { profile: o.profile } : {}), ...(o.resume ? { resume: true } : {}) }); return; }
      const { liveStateRoot } = await import('../live.js');
      const { loadOrgans, liveOrganFacts, organViewLines, organViewRow, readOrganMemory, readOrganState } = await import('../../kit/elan-organ/index.js');
      const stateRoot = liveStateRoot();
      const organs = loadOrgans().filter(x => !o.organ || x.name === o.organ);
      if (o.organ && !organs.length) { console.error(`eln elan organs: no organ ${o.organ}`); process.exitCode = 1; return; }
      if (o.tick) {
        const organ = organs[0];
        if (!o.organ || !organ?.spec || organ.spec.level !== 'live') {
          console.error(organ?.errors.join(' · ') || '--tick requires --organ <live organ id>');
          process.exitCode = 1;
          return;
        }
        const { triggerOrganWork } = await import('../../kit/elan-organ/trigger-work.js');
        const now = new Date();
        const r = await triggerOrganWork(organ.spec, stateRoot, await liveOrganFacts(organ.spec, stateRoot, now), now);
        if (!o.json) console.log(`tick ${organ.name}: ${r.line} · moves ${r.moves.length}`);
        if (r.note?.unitsLeft.length || r.missing.length) process.exitCode = 1;
      }
      const { readGenerationHarvest, generationHarvestLines } = await import('../../kit/elan-organ/generation-harvest.js');
      const rows = organs.map(x => ({ ...organViewRow(x, readOrganState(stateRoot, x.name), readOrganMemory(stateRoot, x.name)), generations: readGenerationHarvest(stateRoot, x.name) }));
      if (o.json) { console.log(JSON.stringify(rows)); return; }
      if (!rows.length) { console.log('no organs declared (graphs/loop-agents/_organs/<id>/organ.yaml)'); return; }
      for (const r of rows) for (const l of [...organViewLines(r), ...generationHarvestLines(r.generations)]) console.log(l);
      if (rows.some(r => !r.ok)) process.exitCode = 1;
    });
}
