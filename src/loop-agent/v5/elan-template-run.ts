import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { landTrainQueuePath } from '../../land-graph/train/queue.js';
import { dirname, join, resolve } from 'node:path';

export const REPO = resolve(import.meta.dir, '..', '..', '..');
export const elanTemplatesDir = (repo = REPO): string => join(repo, 'graphs', 'loop-agents', '_templates');
/** A template's dir: the repo's _templates, then each installed organ pack's (ELAN-ORGAN-PLUGIN-PACK) — the repo path when nowhere
 *  (so the «no template» line names the repo dir). */
export function elanTemplateDir(template: string, repo = REPO): string {
  const { installedOrganPacks, packTemplatesDir, templateDirIn } = require('../../kit/elan-organ/organ-packs.js') as typeof import('../../kit/elan-organ/organ-packs.js');
  return templateDirIn([elanTemplatesDir(repo), ...installedOrganPacks().map(p => packTemplatesDir(p.pkg))], template) ?? join(elanTemplatesDir(repo), template);
}

/** Env names an organ keeps after sanitize in the minimal world (a process needs these to start; nothing else is inherited). */
const MINIMAL_ENV_KEEP = ['PATH', 'HOME', 'USER', 'LANG', 'TERM', 'TMPDIR', 'SHELL']; // not-policy: the OS process minimum
const LOCAL_ORGAN = 'child-harness'; // not-policy: the one organ a bare git checkout can grow without a federation

export async function core(stateRoot: string, cwd: string, universe: 'prod' | 'test' | 'sim' | 'replay' = 'prod', bodyRoots?: { worktreeRoot: string; salvageRoot: string; source: string }) {
  const { minimalWorld } = await import('./world.js');
  const { createElanLedger } = await import('./elan-ledger.js');
  const world = minimalWorld({ stateRoot, localOrgan: LOCAL_ORGAN, cwd, universe, envKeep: MINIMAL_ENV_KEEP, ...(bodyRoots ? { bodyRoots } : {}) });
  return { world, ledger: createElanLedger(world.ledgerRoot, () => new Date()) };
}

/** ELAN-WORKDIR-CONTRACT · receptor: the nexus world guide of THIS universe (its own state root) lays its workdir facts (repo ·
 *  worktree root · eln · gate) over the minimal world. No guide (a fresh universe · a single PC) = the minimal defaults, each
 *  marked «minimal: …» in the contract provenance. Read-only: a universe without a world db is not given one. */
/** a plain (non-git) folder: the guide-overlaid world with no repo anywhere (workdir · locations). */
export async function plainFolderGuideWorld(stateRoot: string, world: import('./world.js').ElanWorld): Promise<import('./world.js').ElanWorld> {
  const { plainFolderWorld } = await import('./world.js');
  return plainFolderWorld(await withGuideWorkdir(stateRoot, world));
}

/** ELAN-CODE-BODY-PLACEMENT (12-06 dev-mission rehearsal: «unobservable: world locations gate · train» — a code Elan's pack needs
 *  the places its harness graph lands through, and no receptor named them): the gate the world guide declares (its tool on its
 *  hosts) and the land train this universe runs (its queue file exists) become world locations — observed facts, never hints. */
export function withObservedPlaces(stateRoot: string, world: import('./world.js').ElanWorld): import('./world.js').ElanWorld {
  const gate = world.workdir?.gate?.value ?? null;
  const trainQueue = landTrainQueuePath(stateRoot);
  const places: Record<string, string> = {
    ...(gate && !world.locations.gate ? { gate: `${gate.tool}${gate.hosts.length ? `@${gate.hosts.join(',')}` : ''}` } : {}),
    ...(existsSync(trainQueue) && !world.locations.train ? { train: trainQueue } : {}),
  };
  return Object.keys(places).length ? { ...world, locations: { ...world.locations, ...places } } : world;
}

export async function withGuideWorkdir(stateRoot: string, world: import('./world.js').ElanWorld): Promise<import('./world.js').ElanWorld> {
  try {
    const { worldDbPath } = await import('../../nexus/world/store.js');
    if (!existsSync(worldDbPath(stateRoot))) return world;
    const { GuideStore } = await import('../../nexus/world/guide/store.js');
    const { overlayGuideWorkdir } = await import('./world.js');
    const s = new GuideStore(stateRoot);
    try {
      const g = s.latest();
      const w = g?.model.workdir ? overlayGuideWorkdir(world, { version: g.version, adapter: g.adapter, workdir: g.model.workdir }) : world;
      return withObservedPlaces(stateRoot, w);
    } finally { s.close(); }
  } catch { return world; }
}

/** The plan a run would follow — template lint · weight · matched recipes · work units · the workflow's approval cards and steps.
 *  Reads the template only: no world, no ledger, no organ, no state write. */
export async function elanDryRun(template: string, opts: { goal: string; doneWhen: string[]; item: string[] }, repo = REPO): Promise<{ ok: boolean; lines: string[] }> {
  const { lintAgentDir } = await import('../v3/agent-yaml.js');
  const { weighJob } = await import('./elan-life.js');
  const { parseElanPack, parseElanWorkflow, recipesFor, approvalCardOf, workUnitsOf, skillOf, bodyGraphOf } = await import('./elan-pack.js');
  const lint = lintAgentDir(elanTemplateDir(template, repo), { triggersDir: join(repo, 'graphs', 'triggers') });
  if (!lint.present) return { ok: false, lines: [`no template ${template} (${elanTemplatesDir(repo)})`] };
  if (!lint.ok || !lint.compiled?.task) return { ok: false, lines: [`template ${template} refused — ${lint.errors.join(' · ') || 'not a task template'}`] };
  const t = lint.compiled; const spec = t.task!;
  const pack = parseElanPack(t.domainPackText ?? '', t.id);
  const wf = parseElanWorkflow(t.workflowText ?? '');
  if (!pack.pack || !wf.graph) return { ok: false, lines: [`template ${template} refused — ${[...pack.errors, ...wf.errors].join(' · ')}`] };
  const doneWhen = [...opts.doneWhen, ...spec.doneWhen];
  const scoped = [...new Set(wf.graph.nodes.filter(n => n.recipe === 'handler:elan-work').flatMap(n => workUnitsOf(n) ?? []))];
  const items = opts.item.length ? opts.item : scoped.length ? scoped : [opts.goal];
  const w = weighJob(spec, pack.pack, opts.goal, items.length);
  const cls = spec.weight.classes[w.weight];
  const recipes = recipesFor(pack.pack, opts.goal);
  const lines = [
    `template ${t.id} · lint ok · cap L${spec.cap} · ladder ${spec.organs.ladder.join(' → ')} (start ${recipes.find(r => r.rung)?.rung ?? spec.organs.start})`,
    `weight ${w.weight} (${w.why}) · organ max ${cls.organMax} · parallel ${cls.parallel} · secrets ${cls.secrets ? spec.secretScope.join(',') || '-' : 'off'}`,
    `done-when ${doneWhen.join(' ∧ ') || '— (required: the run would be refused)'}`,
    `units ${items.length}: ${items.join(' · ')}`,
    `recipes ${recipes.map(r => r.id).join(' · ') || '-'} · needs ${pack.pack.needs.join(',') || '-'} · judges ${Object.keys(pack.pack.judges).join(',') || '-'}`,
  ];
  let node: string | undefined = wf.graph.entryNode; const seen = new Set<string>(); let step = 0;
  while (node && !wf.graph.terminalNodes.includes(node) && !seen.has(node)) {
    seen.add(node);
    const n = wf.graph.nodes.find(x => x.nodeId === node);
    if (!n) break;
    step += 1;
    const what = n.recipe === 'handler:elan-approval' ? `approval card «${approvalCardOf(n) ?? n.nodeId}»`
      : n.recipe === 'handler:elan-work' ? `work ${(workUnitsOf(n) ?? items).join(' · ')}`
      : n.recipe === 'handler:elan-skill' ? `skill ${skillOf(n)}` : n.recipe === 'handler:elan-done-when' ? 'done-when judge'
      : n.recipe === 'handler:elan-graph' ? await bodyLine(bodyGraphOf(n), repo) : n.recipe;
    lines.push(`  ${String(step).padStart(2)}. ${n.nodeId} — ${what}`);
    const e = wf.graph.edges.find(x => x.from === node);
    node = e && 'map' in e && e.map ? (e.map as Record<string, string>).ok : undefined;
  }
  return { ok: doneWhen.length > 0, lines };
}

/** `body graph <path> — <nodes> nodes · supervisor <ref> · <path to done>` (the harness graph an Elan walks as its body). */
async function bodyLine(graph: string | null, repo: string): Promise<string> {
  if (!graph) return 'body graph — none named (input.graph)';
  const { harnessBodyPath } = await import('../../kit/elan-mission/harness-body.js');
  const p = harnessBodyPath(graph, repo);
  if (!existsSync(p)) return `body graph ${graph} — missing`;
  const { parse } = await import('yaml');
  const d = parse(require('node:fs').readFileSync(p, 'utf8')) as { nodes?: unknown[]; supervisors?: { ref?: string }[] };
  return `body graph ${graph} — ${d.nodes?.length ?? 0} nodes · supervisor ${d.supervisors?.[0]?.ref ?? 'none'}`;
}

/** The live body port: one unit = one harness-graph run (runGraph over the YAML's own units) · receptor facts in context.world ·
 *  run-doctor supervises (up = its resident contract file is fresh · unobserved or stale = down → the Elan as captain). */
type GraphPart = Pick<import('../../kit/elan-organ/live.js').LiveElanRequest, 'role' | 'upstream'>;

export function liveGraphBody(stateRoot: string, cwd?: string, template?: string, part?: GraphPart,
  plugin?: string): import('./elan-life.js').ElanGraphBodyPort {
  return async ({ elan, unit, ask, graph, world, workdir, attempt, signal }) => {
    const { runHarnessBody } = await import('../../kit/elan-mission/harness-body.js');
    let handlers: import('../../graph-runner/in-process-registry.js').InProcessHandlerRegistry | undefined;
    let capabilityProviders: import('../../graph-runner/capabilities.js').GraphCapabilityRegistry | undefined;
    let packRoot: string | undefined;
    if (graph.startsWith('plugin:')) {
      const name = graph.slice('plugin:'.length);
      if (!plugin || !/^[a-z][a-z0-9-]*$/u.test(plugin) || !/^[a-z][a-z0-9-]*$/u.test(name) || !workdir || !part || !cwd)
        throw new Error('Plugin graph requires a bundled organ, project folder and workdir');
      const { loadDeclaredPluginHandler } = await import('../../plugins/core/declared-handler.js');
      const bundled = join(REPO, 'plugins');
      const holds = (pack: string) => existsSync(join(pack, 'graphs', 'loop-agents', '_templates', template ?? '', 'agent.yaml'));
      // ORGAN-HTML-REPORT: a pack installed in the user's universe (a customer pack kept out of the repo) runs its graph too —
      // its own code is never loaded: its nodes use the built-in handlers (organ-html-report …) or a bundled pack's handler of
      // the graph's name (reviewed code). A bundled pack keeps its own declared handler.
      let installed = false;
      packRoot = join(bundled, plugin);
      if (!holds(packRoot)) {
        const { installedOrganPacks } = await import('../../kit/elan-organ/organ-packs.js');
        const found = installedOrganPacks(stateRoot).find(p => p.plugin === plugin);
        if (!found || !holds(found.pkg)) throw new Error('Plugin graph template is unavailable in the bundled or installed organ');
        packRoot = found.pkg; installed = true;
      }
      graph = join(packRoot, 'graphs', name + '.yaml');
      type Handler = import('../../graph-runner/in-process-registry.js').InProcessHandler;
      type Bookforge = import('../../graph-runner/capability-providers/bookforge-app-docs.js').BookforgePdfResult;
      const handler = await loadDeclaredPluginHandler<(context: Parameters<Handler>[0] & {
        renderBookforge?: (book: string) => Promise<Bookforge>;
      }) => ReturnType<Handler>>(bundled, name, installed ? undefined : plugin);
      // a graph without a pack handler runs on the built-in handlers alone (the graph runner refuses an unknown handler: name)
      const wrapped: Handler | undefined = handler ? context => handler({
        ...context,
        async renderBookforge(book) {
          const { listInstalledPlugins } = await import('../../plugins/install/plugin-install.js');
          if (!listInstalledPlugins(stateRoot).some(installed => installed.name === 'bookforge'))
            throw new Error('Bookforge 플러그인 미설치');
          const { skillTools } = await import('../../kit/skill-tool/declarations.js');
          const { skillToolRunner } = await import('../../kit/skill-tool/runner.js');
          const runner = skillToolRunner(skillTools(stateRoot), { secret: async () => undefined });
          return await runner.run('bookforge', { manuscript: book, style: 'business' }, book) as Bookforge;
        },
      }) : undefined;
      handlers = wrapped ? { [name]: wrapped } : {};
      // Bind only the handler already declared by this bundled organ, and only to the
      // contracts declared by its graph. Installed packs cannot introduce code.
      if (wrapped) {
        const { parse } = await import('yaml');
        const doc = parse(readFileSync(graph, 'utf8')) as { apiVersion?: string; nodes?: { id?: string; requires?: string }[] };
        if (doc.apiVersion === 'elanous.dev/graph/v2') {
          const { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } = await import('../../graph-runner/capabilities.js');
          const prefix = name.endsWith('-package') ? name.slice(0, -'-package'.length) : name;
          const ids = [...new Set((doc.nodes ?? []).flatMap(n => typeof n.id === 'string' && n.requires === `${prefix}.${n.id}@1` ? [n.requires as import('../../graph-runner/capabilities.js').GraphContractId] : []))];
          let registry = emptyGraphCapabilityRegistry();
          for (const id of ids) registry = registerGraphCapabilityContract(registry, { id, input: { type: 'object' }, output: { type: 'object' } });
          if (ids.length) capabilityProviders = registerGraphCapabilityProviderDeclaration(registry, {
            id: name, provides: ids, tier: 'free', invoke: async context => {
              const result = await wrapped({ ...context, input: context.graphInput });
              return result.result === undefined ? { ...result, result: {} } : result;
            },
          });
        }
      }
    }
    const supervisorUp = await runDoctorUp(stateRoot);
    const r = await runHarnessBody({ graph, root: join(stateRoot, 'elans', elan), runId: `${elan}-${unit.replace(/[^A-Za-z0-9-]+/gu, '-').slice(0, 40)}-a${attempt}`, ask,
      context: { unit, ...(part ? { part, projectRoot: cwd, elan, template, attempt } : {}), ...(packRoot ? { packRoot } : {}), world: { name: world.name, organs: world.organs, locations: world.locations, secrets: world.secrets }, ...(workdir ? { workdir } : {}) },
      supervisorUp, elan, ...(signal ? { signal } : {}), ...(handlers ? { handlers } : {}), ...(capabilityProviders ? { capabilityProviders } : {}) });
    return { ok: r.ok, outcome: r.outcome, summary: r.summary, path: r.path, autopsies: r.autopsies, supervisor: r.supervisor.acting };
  };
}
async function runDoctorUp(stateRoot: string): Promise<boolean> {
  // the body graph's supervisor is up when its resident contract file is fresh (the organs' rule · kit/elan-organ/sources)
  const { residentStatus } = await import('../../kit/elan-organ/sources.js');
  const { loadEscalationPolicy } = await import('../../kit/elan-organ/escalate.js');
  const p = loadEscalationPolicy().policy;
  return !!p && residentStatus(stateRoot, p.supervisor.agent, Date.now(), p.supervisor.freshMin) === 'up';
}

interface TestUniverseSimConfig {
  readonly locations?: Readonly<Record<string, string>>;
  readonly organs?: readonly string[];
  readonly host?: import('../../worker/fleet-batch.js').BatchHost;
  readonly prReady?: Readonly<Record<string, PrReadyInfo>>;
  readonly greenDir?: string;
  readonly fault?: { readonly target?: 'organ' | 'judge'; readonly reason: string } | null;
  readonly summary?: string;
}

function loadElanTestSimConfig(cfgDir: string, stateRoot: string): TestUniverseSimConfig | null {
  for (const dir of [cfgDir, stateRoot]) {
    const file = join(dir, 'elan-test-sim.json');
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as TestUniverseSimConfig;
    } catch { /* ignore unreadable fixture */ }
  }
  return null;
}

export async function runOne(template: string, opts: { goal: string; doneWhen: string[]; item: string[]; area: string[]; reuse: string | null; json: boolean; approve?: string[] }): Promise<number> {
  const area: Record<string, string> = {};
  for (const kv of opts.area) { const i = kv.indexOf('='); if (i > 0) area[kv.slice(0, i)] = kv.slice(i + 1); }
  // ELAN-HINT-FREE-KPI: what the person handed in outside the world (approvals) — area keys and steer notes the Elan adds itself
  const hints = (opts.approve ?? []).map((a) => ({ kind: 'approval' as const, from: 'cli', text: a }));
  const opened = await openTemplateElan(template, { goal: opts.goal, doneWhen: opts.doneWhen, items: opts.item, area, owner: 'cli', reuse: opts.reuse, hints }, { approve: opts.approve ?? [] });
  if ('refused' in opened) {
    if (opts.json) console.log(JSON.stringify({ template, verdict: 'failed', reason: opened.refused, refused: opened.refused }));
    else console.error(`eln elan: ${opened.refused}`);
    return 1;
  }
  const h = opened.handle;
  try {
    process.on('SIGINT', () => h.stop('SIGINT'));
    const r = await h.done;
    if (opts.json) console.log(JSON.stringify(r));
    else console.log(`${r.id} ${r.verdict} · ${r.weight} · organs ${r.steps} · ticks ${r.ticks} · ${r.reason} · world ${r.world.name} · residue ${r.cleanse.residue.length}${r.needsApproval.length ? ` · needs approval: ${r.needsApproval.join(' · ')}` : ''}`);
    if (!opts.json && r.remote?.display) console.error(r.remote.display);
    return r.verdict === 'done' ? 0 : 1;
  } finally { opened.close(); }
}

/** Start one Elan of a template on this checkout — the one path `eln elan run` and a live organ (kit/elan-organ live.ts) take:
 *  lint the template · the minimal world ⊕ this universe's world guide · the one assignment door on its organs · its own ledger
 *  claim (lease) · its own memory · the workdir contract read from the world. `model` = the brain the organ chose (fleet
 *  params.model on the `eln-model` runtime · claude:/agy: = their ACP subscription) · null = the runtime default. */
export async function openTemplateElan(template: string, req: import('./elan-life.js').ElanRequest, opts: { approve?: readonly string[]; model?: string | null; cwd?: string; part?: GraphPart; approval?: import('./elan-life.js').ApprovalPort;
  /** WEAVE-ELAN-NODE: open exactly this template dir (the one a weave cell was checked against) instead of the id lookup. */
  dir?: string;
  /** Internal worktree provisioned by the daily canary, not a user-supplied workdir hint. */
  canaryWorktree?: boolean } = {}):
  Promise<{ readonly handle: import('./elan-life.js').ElanHandle; close(): void } | { readonly refused: string; readonly busy?: boolean; readonly permanent?: boolean }> {
  const { lintAgentDir } = await import('../v3/agent-yaml.js');
  const { liveStateRoot } = await import('../live.js');
  const { startElan } = await import('./elan-life.js');
  const { createWorkerFleet } = await import('../../worker/fleet.js');
  const { createChildHarnessFleetDriver } = await import('../../worker/fleet-child-harness.js');
  const { createHandFleetDriver, elsSocketRequester } = await import('../../worker/fleet-hand.js');
  const { createTaFleetDriver } = await import('../../worker/fleet-ta.js');
  const { WorkerRegistryStore } = await import('../../nexus/worker-registry/store.js');
  const { nexusRootDir } = await import('../../nexus/paths.js');
  const { createSqliteGraphMemoryPort } = await import('../../graph-runner/memory-scopes.js');
  const dir = opts.dir ?? elanTemplateDir(template);
  const lint = lintAgentDir(dir, { triggersDir: join(REPO, 'graphs', 'triggers') });
  // permanent = no retry can change it (a missing or broken template · a code body outside a checkout): the organ asks its owner once
  // instead of spending runs on it (ELAN-BODY-NO-GIT-WORKDIR · DOOR-PERMANENT-REFUSAL)
  if (!lint.present) return { refused: `no template ${template} (${elanTemplatesDir()})`, permanent: true };
  if (!lint.ok || !lint.compiled) return { refused: `template ${template} refused — ${lint.errors.join(' · ')}`, permanent: true };
  // a git dir (bare · the HQ repo.git) or a dir inside one: the repo the bodies branch from is the git dir itself (ORGAN-BARE-REPO)
  const asked = opts.cwd ?? process.cwd();
  const repoOf = gitRepoOf(asked);
  const cwd = repoOf?.kind === 'gitdir' ? repoOf.root : asked;
  // only a body whose «done» is a PR (deliverable code) needs a git checkout — a document · data · media body works in its own
  // contract dir, so a single-machine user's plain folder runs it (12-04 installed build aws2: every body refused in a plain folder)
  const kind = lint.compiled.task?.organs.deliverable ?? 'code';
  const inCheckout = insideGitCheckout(cwd);
  if (!inCheckout) {
    const { loadChildHarnessEngineSettings, bodyNeedsCheckout } = await import('../../worker/child-harness-graph.js');
    const { workerFleetPolicyPath } = await import('../../worker/fleet.js');
    if (bodyNeedsCheckout(loadChildHarnessEngineSettings(workerFleetPolicyPath()), kind)) {
      return { refused: `a ${kind} Elan works in a worktree of a git repo — ${cwd} is not a git checkout`, permanent: true };
    }
  }
  const stateRoot = liveStateRoot();
  // the world's memory universe = the contract's (a --config-dir / --test run is not «prod» — 12-03 gcp4)
  const wd = await elanWorkdirResolver();
  const universe = wd.resolve('probe', cwd).universe;
  const { getElanousConfigDir } = await import('../../elanous-config-dir.js');
  const testSim = universe !== 'prod' ? loadElanTestSimConfig(getElanousConfigDir(), stateRoot) : null;
  const { world: minimal } = await core(stateRoot, cwd, universe, wd.bodyRoots);
  // a plain folder is no repo: the world names none (the body works in its own contract dir)
  const baseWorld = inCheckout ? await withGuideWorkdir(stateRoot, minimal) : await plainFolderGuideWorld(stateRoot, minimal);
  const world = testSim ? {
    ...baseWorld,
    ...(testSim.host ? { host: testSim.host } : {}),
    ...(testSim.organs ? { organs: testSim.organs } : {}),
    ...(testSim.locations ? { locations: { ...baseWorld.locations, ...testSim.locations } } : {}),
  } : baseWorld;
  const store = new WorkerRegistryStore(join(nexusRootDir(), 'worker-registry.sqlite'));
  try {
    // WORKER-UNIFY-ONE-DOOR — the organs an Elan grows go through the one assignment door (brain pick · cell lease · row).
    const door = (() => {
      const { fleetDoor, liveAssignParts } = require('../../worker/assign.js') as typeof import('../../worker/assign.js');
      const parts = liveAssignParts();
      return parts.policy ? fleetDoor({ policy: parts.policy, store: parts.store, silenceMin: parts.silenceMin, now: () => Date.now() }) : undefined;
    })();
    let simClockMs = Date.now();
    let simSpawnCount = 0;
    const simDrivers: import('../../worker/fleet.js').FleetDriver[] = testSim
      ? world.organs.map((driverId) => ({
          id: driverId,
          async spawn(input, _p, emit) {
            const seq = ++simSpawnCount;
            const unitMatch = /\bunit:\s*([^\n]+)/u.exec(input.goal ?? '');
            const unit = unitMatch?.[1]?.trim() ?? 'unit';
            const fault = testSim.fault?.target === 'organ' ? testSim.fault : null;
            setTimeout(() => emit({
              kind: 'result',
              ok: !fault,
              summary: fault ? fault.reason : (testSim.summary ?? `PR ${unit} ready; pregate green`),
            }), 0);
            return { ref: `${driverId}-sim-${seq}`, registryId: `organ:${driverId}-sim-${seq}`, adopt: false };
          },
          async collect() { return {}; },
          async stop(ref) { return `stopped ${ref}`; },
        }))
      : [createChildHarnessFleetDriver(), createHandFleetDriver(elsSocketRequester()), createTaFleetDriver()];
    const base = createWorkerFleet({ store, drivers: simDrivers, ...(door ? { door } : {}) });
    // the organ's brain choice rides every organ this Elan grows: params.model (the registry row · the door's lease row) ⊕ the run
    // contract's ELANOUS_LLM_MODEL (the body's `eln agent` model — child-harness argv has no --model; 12-04 gcp4: the `eln-model`
    // runtime argv puts --provider before `agent`, which `eln` refuses) — never a raw vendor CLI (claude:/agy: = their ACP adapter)
    const model = opts.model?.trim() || null;
    const fleet: typeof base = model ? { ...base, spawn: (r) => base.spawn({ ...r, params: { ...(r.params ?? {}), model } }) } : base;
    const approve = opts.approve ?? [];
    // ELAN-CODE-BODY-PLACEMENT: a code organ with no slot here rides the fleet conductor's placement (its ledger · its tick)
    const overflowFleet = (() => {
      try {
        const { conductorOverflowFleet } = require('../../kit/fleet-conductor/external-goal.js') as typeof import('../../kit/fleet-conductor/external-goal.js');
        const { loadFleetConductorPolicy } = require('../../kit/fleet-conductor/graph-nodes.js') as typeof import('../../kit/fleet-conductor/graph-nodes.js');
        const fc = loadFleetConductorPolicy();
        // ELAN-REPAIR-GOAL-CONTRACT-MISSING: a land repair unit rides as its PR's one repair goal — the conductor's repair kind ⊕ the
        // repair cell's contract and done-when (policy values: fleet-conductor.yaml board.kinds · repair-cell.yaml contract_claims)
        const { loadRepairCellPolicy, repairCellContract, repairClaimOf } = require('../../land-graph/repair-cell.js') as typeof import('../../land-graph/repair-cell.js');
        const rk = fc.board.kinds.find(k => k.repairsPr);
        // an unreadable repair-cell policy = no repair option (the unit stays an Elan goal with its own planned-scene contract) —
        // never a repair goal that silently lost its class's claim
        const rp = (() => { try { return loadRepairCellPolicy(); } catch { return null; } })();
        const { loadOrgans } = require('../../kit/elan-organ/spec.js') as typeof import('../../kit/elan-organ/spec.js');
        const progressMin = loadOrgans(undefined, null, []).find(organ => organ.spec?.form.source === 'land-ledger-refused')
          ?.spec?.form.repairProgressMin;
        const claim = (pr: number, cls: string): string | null => (rp ? repairClaimOf(rp, pr, cls) : null);
        const repair = rk && rp ? { prefix: rk.prefix, kind: rk.kind, progressMin,
          contract: (id: string, pr: number, cls: string) => repairCellContract(id, pr, cls, claim(pr, cls)),
          done: (pr: number, cls: string) => claim(pr, cls) ?? `#${pr} passes the light pregate at a new head, is no longer refused for ${cls} and leaves draft` } : undefined;
        return conductorOverflowFleet({ dir: join(stateRoot, 'loop-agents', 'fleet-conductor'), staleMin: fc.lock.staleMin, policy: base.policy, world: 'ops', version: 'elan', ...(repair ? { repair } : {}) });
      } catch { return undefined; }
    })();
    const { configuredElanRemote } = await import('./remote-client.js');
    const remote = configuredElanRemote(stateRoot);
    const { installedOrganPacks, packTemplatesDir } = await import('../../kit/elan-organ/organ-packs.js');
    const plugin = installedOrganPacks(stateRoot).find(p => join(packTemplatesDir(p.pkg), template) === dir)?.plugin;
    const judge: import('./elan-life.js').DoneWhenJudge = testSim
      ? async (check, ctx) => {
          if (testSim.fault?.target === 'judge') return { ok: false, evidence: testSim.fault.reason };
          const { pregateGreenDir } = await import('../../commitment/pregate-receipt-dir.js');
          const greenDir = testSim.greenDir ?? pregateGreenDir();
          return createPrReadyJudge(async (unit) => {
            const info = testSim.prReady?.[unit];
            if (!info) throw new Error(`no simulated PR fixture for ${unit}`);
            return info;
          }, greenDir)(check, ctx);
        }
      : prReadyJudge;
    const explicitCwd = opts.cwd?.trim() || null;
    // ELAN-HINT-FREE-KPI: an explicit workdir outside the world guide is an external hint; world-supplied locations are not.
    const worldSuppliedRepo =
      (baseWorld.workdir?.repo?.source.startsWith('world-guide ') && resolve(baseWorld.workdir.repo.value) === resolve(cwd)) ||
      (!!testSim?.locations?.repo && resolve(testSim.locations.repo) === resolve(cwd));
    const baseHints = req.hints ?? [];
    const hints = explicitCwd && !opts.canaryWorktree && !worldSuppliedRepo && !baseHints.some(h => h.kind === 'workdir' && resolve(h.text) === resolve(explicitCwd))
      ? [...baseHints, { kind: 'workdir' as const, from: req.owner || 'cli', text: explicitCwd }]
      : baseHints;
    const startReq = hints.length !== baseHints.length ? { ...req, hints } : req;
    const h = await startElan(startReq, {
      ...(remote ? { remote } : {}),
      template: lint.compiled, fleet, ...(overflowFleet ? { overflowFleet } : {}), worldGuide: null, minimalWorld: () => world,
      memoryPort: (w) => createSqliteGraphMemoryPort({ root: w.memory.root, identity: { memberId: w.memory.tenant, universe: w.memory.universe, provenance: w.memory.universe === 'prod' ? 'real' : w.memory.universe === 'replay' ? 'replay' : 'sim' } }),
      secrets: () => null, skills: () => null, env: process.env,
      // approval cards: the steps the person named with --approve (node id, with or without «ask-») · any other card stops the run
      // (an organ part's cards go through the organ's ask desk instead — one ask per question for the whole organ · ELAN-ORGAN-ASK-DEDUPE)
      approval: opts.approval ?? { ask: async (c) => (approve.some(a => a === c.node || `ask-${a}` === c.node) ? 'approved' : null) },
      now: testSim ? () => new Date(simClockMs) : () => new Date(),
      judge,
      sleep: testSim ? async (ms) => { simClockMs += ms; await new Promise(r => setTimeout(r, 0)); } : (ms) => new Promise(r => setTimeout(r, ms)),
      log: (event, data) => { try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('loops.elan', event, data); } catch { /* logging never blocks */ } },
      holder: `cli-${process.pid}-${randomUUID().slice(0, 8)}`,
      // the contract is read from the world (receptor) — never from goal text or PATH
      workdir: { policy: wd.policy, resolve: ({ id, world: w }) => { const c = wd.fromWorld(id, w.workdir); return model ? { ...c, env: { ...c.env, ELANOUS_LLM_MODEL: model } } : c; } },
      graphBody: liveGraphBody(stateRoot, cwd, template, opts.part, plugin),
    });
    if ('refused' in h) { store.close(); return { refused: `refused — ${h.refused}`, ...(h.busy ? { busy: true } : {}) }; }
    let closed = false;
    const close = (): void => { if (!closed) { closed = true; store.close(); } };
    void h.done.finally(close).catch(() => undefined);
    return { handle: h, close };
  } catch (e) { store.close(); throw e; }
}

/** ELAN-WORKDIR-CONTRACT: this process's run-contract resolver for an Elan run (the child-harness organ's layout from
 *  worker-fleet.yaml · the universe and eln from src/instance — read once, never from PATH/HOME). */
export async function elanWorkdirResolver() {
  const { loadElanWorkdirPolicy, resolveCurrentElanWorkdir, resolveElanWorkdirFromWorld } = await import('../../worker/workdir-contract.js');
  const { loadWorkerFleetPolicy } = await import('../../worker/fleet.js');
  const policy = loadElanWorkdirPolicy();
  const ch = loadWorkerFleetPolicy().drivers[LOCAL_ORGAN];
  const resolve = (run: string, repo: string | null) =>
    resolveCurrentElanWorkdir({ run, repo, worktreeRoot: ch?.workspaceDir ?? null, salvageRoot: ch?.salvageDir ?? null }, policy);
  const fromWorld = (run: string, world: import('./world.js').ElanWorldWorkdir | undefined) => resolveElanWorkdirFromWorld(run, world, policy);
  // the local organ's own layout (the minimal world's body roots)
  const bodyRoots = ch?.workspaceDir && ch.salvageDir ? { worktreeRoot: ch.workspaceDir, salvageRoot: ch.salvageDir, source: 'worker-fleet.yaml child-harness' } : undefined;
  return { resolve, fromWorld, policy, bodyRoots };
}

/** The git repo a dir belongs to — read from the file system, no child: a checkout (main tree or worktree) holds a `.git` entry
 *  here or in a parent · a git dir itself (a bare repo, or the HQ's `repo.git` that its seats' worktrees hang off — `HEAD` ⊕
 *  `objects/` ⊕ `refs/`) is a repo too: a code body only needs a repo to `git worktree add` from, never a work tree of its own
 *  (12-06 HQ: land-repair ran from ~/elanous-hq/repo.git and every part was refused «not a git checkout» · ORGAN-BARE-REPO). */
export function gitRepoOf(dir: string): { readonly root: string; readonly kind: 'checkout' | 'gitdir' } | null {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return { root: d, kind: 'checkout' };
    if (isGitDir(d)) return { root: d, kind: 'gitdir' };
    if (dirname(d) === d) return null;
  }
}

function isGitDir(d: string): boolean {
  try { return statSync(join(d, 'HEAD')).isFile() && statSync(join(d, 'objects')).isDirectory() && statSync(join(d, 'refs')).isDirectory(); }
  catch { return false; }
}

export function insideGitCheckout(dir: string): boolean { return gitRepoOf(dir) !== null; }

type PrReadyInfo = { state: string; isDraft: boolean; headRefOid: string };

/** Read the current PR twice around receipt lookup; a moved head cannot inherit an earlier gate. */
export function createPrReadyJudge(readPr: (unit: string) => Promise<PrReadyInfo>, greenDir: string): import('./elan-life.js').DoneWhenJudge {
  return async (check, ctx) => {
    const { defaultDoneWhenJudge } = await import('./elan-life.js');
    if (check !== 'probe:pr-ready' || !/^\d{1,7}$/u.test(ctx.unit)) return defaultDoneWhenJudge(check, ctx);
    try {
      const pr = await readPr(ctx.unit);
      if (pr.state !== 'OPEN' || pr.isDraft !== false || !/^[0-9a-f]{40}$/u.test(pr.headRefOid))
        return { ok: false, evidence: `PR ${ctx.unit} is not open and ready with a valid head` };
      const prefix = `${ctx.unit}-${pr.headRefOid.slice(0, 12)}-`;
      const lanes = existsSync(greenDir) ? readdirSync(greenDir).filter(n => n.startsWith(prefix)) : [];
      const lane = lanes.find(n => {
        try {
          const r = JSON.parse(readFileSync(join(greenDir, n, 'receipt.json'), 'utf8'));
          return r.pr === Number(ctx.unit) && r.head === pr.headRefOid && Array.isArray(r.steps)
            && r.steps.some((s: { name?: string; exit?: number }) => s.name === 'focused' && s.exit === 0)
            && r.steps.every((s: { exit?: number }) => s.exit === 0);
        } catch { return false; }
      });
      if (!lane) return { ok: false, evidence: `PR ${ctx.unit} has no green pregate receipt for ${pr.headRefOid}` };
      const latest = await readPr(ctx.unit);
      if (latest.state !== 'OPEN' || latest.isDraft !== false || latest.headRefOid !== pr.headRefOid)
        return { ok: false, evidence: `PR ${ctx.unit} changed while checking pregate` };
      return { ok: true, evidence: `PR ${ctx.unit} ready at ${pr.headRefOid}; pregate ${lane}` };
    } catch (error) {
      return { ok: null, evidence: `PR ${ctx.unit} readiness unavailable: ${error instanceof Error ? error.message : String(error)}` };
    }
  };
}

const prReadyJudge: import('./elan-life.js').DoneWhenJudge = async (check, ctx) => {
  const { pregateGreenDir } = await import('../../commitment/pregate-receipt-dir.js');
  const { runGhCliWithResultAsync } = await import('../../git-fs/gh-cli.js');
  return createPrReadyJudge(async unit => {
    const r = await runGhCliWithResultAsync(['pr', 'view', unit, '--json', 'state,isDraft,headRefOid']);
    if (!r.ok) throw new Error(r.refused ?? r.stderr.toString('utf8').split('\n')[0]);
    return JSON.parse(r.stdout.toString('utf8')) as PrReadyInfo;
  }, pregateGreenDir())(check, ctx);
};


export const elanTemplateExists = (name: string): boolean => existsSync(join(elanTemplateDir(name), 'agent.yaml'));
