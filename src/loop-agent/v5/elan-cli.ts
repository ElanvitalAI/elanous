// `eln elan run|ls|wake|stop` — the human door to Elans (대표 12-02 22:4x «CLI eln elan …»). A template is
// graphs/loop-agents/_templates/<name>/agent.yaml (mode: task). This process is the Elan's core; its organs are fleet workers
// whose parent is the Elan's registry row. The world comes from the world guide when one is bound (WORLD-GUIDE-VIA-NEXUS) —
// until then the minimal world: one local organ (a child harness in its own worktree of this repo), no secrets, local memory,
// signals to the log.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Command } from 'commander';
import { landTrainQueuePath } from '../../land-graph/train/queue.js';

const REPO = resolve(import.meta.dir, '..', '..', '..');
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

async function core(stateRoot: string, cwd: string, universe: 'prod' | 'test' | 'sim' | 'replay' = 'prod', bodyRoots?: { worktreeRoot: string; salvageRoot: string; source: string }) {
  const { minimalWorld } = await import('./world.js');
  const { createElanLedger } = await import('./elan-ledger.js');
  const world = minimalWorld({ stateRoot, localOrgan: LOCAL_ORGAN, cwd, universe, envKeep: MINIMAL_ENV_KEEP, ...(bodyRoots ? { bodyRoots } : {}) });
  return { world, ledger: createElanLedger(world.ledgerRoot, () => new Date()) };
}

/** ELAN-WORKDIR-CONTRACT · receptor: the nexus world guide of THIS universe (its own state root) lays its workdir facts (repo ·
 *  worktree root · eln · gate) over the minimal world. No guide (a fresh universe · a single PC) = the minimal defaults, each
 *  marked «minimal: …» in the contract provenance. Read-only: a universe without a world db is not given one. */
/** a plain (non-git) folder: the guide-overlaid world with no repo anywhere (workdir · locations). */
async function plainFolderGuideWorld(stateRoot: string, world: import('./world.js').ElanWorld): Promise<import('./world.js').ElanWorld> {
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

async function withGuideWorkdir(stateRoot: string, world: import('./world.js').ElanWorld): Promise<import('./world.js').ElanWorld> {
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
  return async ({ elan, unit, ask, graph, world, workdir, attempt }) => {
    const { runHarnessBody } = await import('../../kit/elan-mission/harness-body.js');
    let handlers: import('../../graph-runner/in-process-registry.js').InProcessHandlerRegistry | undefined;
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
      handlers = handler ? { [name]: context => handler({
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
      }) } : {};
    }
    const supervisorUp = await runDoctorUp(stateRoot);
    const r = await runHarnessBody({ graph, root: join(stateRoot, 'elans', elan), runId: `${elan}-${unit.replace(/[^A-Za-z0-9-]+/gu, '-').slice(0, 40)}-a${attempt}`, ask,
      context: { unit, ...(part ? { part, projectRoot: cwd, elan, template, attempt } : {}), ...(packRoot ? { packRoot } : {}), world: { name: world.name, organs: world.organs, locations: world.locations, secrets: world.secrets }, ...(workdir ? { workdir } : {}) },
      supervisorUp, elan, ...(handlers ? { handlers } : {}) });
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

async function runOne(template: string, opts: { goal: string; doneWhen: string[]; item: string[]; area: string[]; reuse: string | null; json: boolean; approve?: string[] }): Promise<number> {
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
  dir?: string } = {}):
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
        const claim = (pr: number, cls: string): string | null => (rp ? repairClaimOf(rp, pr, cls) : null);
        const repair = rk && rp ? { prefix: rk.prefix, kind: rk.kind,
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
    const h = await startElan(req, {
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

export async function selectLiveOrganGeneration(stateRoot: string, id: string, mission: { line?: string; resume?: boolean; supersedeStaleOnly?: boolean }, now: Date, stop: import('../../kit/elan-organ/store.js').OrganGenerationStop) {
  const { selectOrganGeneration } = await import('../../kit/elan-organ/store.js');
  return selectOrganGeneration(stateRoot, id, mission.resume === true || !mission.line, now, stop, undefined, mission.supersedeStaleOnly);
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
async function organCaptainVoice(profileOpt: string | undefined, organ: string) {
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
  return { policy, profile, members: p.members, async complete(system: string, user: string) {
    const tried: string[] = [];
    for (const step of p.captain) {
      try {
        const route = catalogRoute(step.route);
        const provider = deps.provider(route.provider, route.modelId);
        if (!provider) { tried.push(`${step.route}: unavailable`); continue; }
        const text = await deps.stream([{ role: 'system', content: system }, { role: 'user', content: user }],
          { provider, model: route.modelId, maxTokens: policy.maxTokens, timeoutMs: policy.timeoutMs, signal: AbortSignal.timeout(policy.timeoutMs), usageRole: 'coordinator', usageSite: `elan-captain:${organ}` });
        if (text.trim()) return { text, model: `${step.route} (${route.provider}/${route.modelId})`, tried };
        tried.push(`${step.route}: empty`);
      } catch (e) { tried.push(`${step.route}: ${(e as Error).message.slice(0, 160)}`); }
    }
    throw new Error(`the captain could not think (${profile}): ${tried.join(' · ')}`);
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
  onReport?: (report: Record<string, unknown>) => void;
}

export interface LiveOrganPorts {
  stateRoot?: string;
  load?: typeof import('../../kit/elan-organ/spec.js').loadOrgans;
  decompose?: typeof captainDecompose;
  deps?: typeof import('../../kit/elan-organ/live-wiring.js').liveOrganDeps;
  post?: import('../../kit/elan-organ/mission-folder.js').StageFeedPorts['post'];
}

/** `eln elan organs --run <id> [--units <file>] [--json]` — one live organ from its units to dissolution (kit/elan-organ live.ts).
 *  No --units = the organ forms its units from its own form.source (form-source.ts · ORGANS-LIVE-FROM-SOURCE · graphs/triggers/
 *  land-repair-organ.yaml runs it on the HQ) — fewer than units_at_least = no run. Every run writes <organ>/last-run.json. */
export async function runLiveOrganCli(id: string, unitsFile: string | undefined, maxTicksOpt: number | null, json = false, mission: LiveOrganMission = {}, ports: LiveOrganPorts = {}): Promise<number> {
  const { liveStateRoot } = await import('../live.js');
  const { loadOrgans, driveLiveOrgan, formLandRepairUnits, landLedgerRefusedRows, organMaxTicks, readTried, recordStartedUnits, repairLaneTouched, writeLastRun } = await import('../../kit/elan-organ/index.js');
  const { liveOrganDeps } = await import('../../kit/elan-organ/live-wiring.js');
  const stateRoot = ports.stateRoot ?? liveStateRoot();
  const startedAt = new Date().toISOString();
  const out = (report: Record<string, unknown>): void => {
    const full = { organ: id, at: startedAt, endedAt: new Date().toISOString(), ...report };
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
  let formed: { reason: string; skipped: readonly { pr: number; why: string }[] } | null = null;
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
    const d = await (ports.decompose ?? captainDecompose)(stateRoot, organ.spec, mission.line, mission.context ?? null, mission.profile ?? 'auto', json);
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
    const { runGhCliWithResultAsync } = await import('../../git-fs/gh-cli.js');
    const green = pregateGreenDir();
    const { loadRepairCellPolicy } = await import('../../land-graph/repair-cell.js');
    const { readBoardPointer } = await import('../../ops-dashboard/current-version.js');
    const { listChecklist } = await import('../../release-loop/checklist.js');
    const { readLedger } = await import('../../kit/fleet-conductor/graph-nodes.js');
    const { existingLandRepair } = await import('../../kit/fleet-conductor/external-goal.js');
    let repairPolicy: ReturnType<typeof loadRepairCellPolicy>;
    let boardIds: Set<string>;
    try {
      repairPolicy = loadRepairCellPolicy();
      const version = readBoardPointer();
      boardIds = new Set(version ? listChecklist(version).items.map(item => item.id) : []);
    } catch (e) {
      return fail(1, `repair ownership unreadable: ${String(e)}`);
    }
    const prefix = repairPolicy.cell.idPrefix;
    const goals = readLedger({ dir: join(stateRoot, 'loop-agents', 'fleet-conductor') }).goals;
    const f = await formLandRepairUnits(organ.spec, new Date(), {
      needsNewHead: (cls) => repairPolicy.reviewClasses?.includes(cls) ?? false,
      existingRepair: (pr, head) => existingLandRepair(boardIds, goals, prefix, pr, head),
      rows: () => landLedgerRefusedRows(stateRoot),
      laneTouched: (since) => repairLaneTouched(stateRoot, since),
      tried: () => readTried(stateRoot, id),
      greenReceipt: (pr, head) => findPregateReceipt(green, pr, head),
      pr: async (pr) => {
        const r = await runGhCliWithResultAsync(['pr', 'view', String(pr), ...(repo.slug ? ['-R', repo.slug] : []), '--json', 'state,isDraft,headRefOid']);
        if (!r.ok) throw new Error(r.refused ?? r.stderr.toString('utf8').split('\n')[0]);
        return JSON.parse(r.stdout.toString('utf8')) as { state: string; isDraft: boolean; headRefOid: string };
      },
    });
    formed = { reason: f.reason, skipped: f.skipped };
    console.error(`${id}: ${f.form ? 'forms' : 'no run'} — ${f.reason}${f.skipped.length ? ` · skipped ${f.skipped.map(x => `#${x.pr} (${x.why})`).join(' · ')}` : ''}`);
    if (!f.form) { out({ outcome: f.unreadable ? 'fail' : 'ok', formed: false, reason: f.reason, units: f.units.map(u => u.id), skipped: f.skipped }); return f.unreadable ? 1 : 0; }
    units = [...f.units];
    for (const u of f.units) heads.set(u.id, u.head);
  }
  const cwd = mission.context ? resolve(mission.context) : mission.stageRef ? mission.folder : (!unitsFile ? repo.root ?? undefined : undefined);
  const deps = await (ports.deps ?? liveOrganDeps)(spec, stateRoot, { ...(cwd ? { cwd } : {}), print: (l) => (json ? console.error : console.log)(l) });
  {
    const { confirmOrganSlotStopped, organOwnerGone, STALE_ORGAN_OWNER } = await import('../../kit/elan-organ/store.js');
    const { ledger } = await core(stateRoot, process.cwd());
    try {
      const selected = await selectLiveOrganGeneration(stateRoot, id, mission, new Date(), (slot, state, reason) => {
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
      });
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
  const { processBirthId } = await import('../../self-dev/run-store.js');
  const start = processBirthId(process.pid);
  const owner = { pid: process.pid, host: hostname(), ...(start ? { start } : {}) };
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
  // The strict wall and grace comparisons each need a boundary tick, then one tick observes termination.
  const shutdownTicks = Math.floor(graceMs / tickEveryMs) + 3;
  const maxTicks = organMaxTicks(spec, tickEveryMs, maxTicksOpt)
    + (maxTicksOpt !== null && Number.isFinite(maxTicksOpt) && maxTicksOpt > 0 ? 0 : shutdownTicks);
  const r = await driveLiveOrgan({ spec, units, maxTicks, tickEveryMs,
    ...(mission.supersedeStaleOnly ? { startDormant: true } : {}),
    ...(mission.folder ? { missionFolder: resolve(mission.folder) } : {}),
    ...(packFolder ? { packFolder } : {}),
  }, tracked);
  const settled = await mf.settle();
  const aggregate = r.aggregates.at(-1);
  const line = `${id}: ${r.dissolved ? `dissolved · ${r.note?.reason}` : `not dissolved after ${r.ticks} ticks`} · Elans ${r.elans.map(e => `${e.role}=${e.elan}@${e.brain.route}:${e.end}`).join(' ')} · package ${r.aggregates.at(-1)?.outcome ?? '-'} · ${r.delivered ? 'delivered' : 'not delivered'}`;
  (json ? console.error : console.log)(line + settled.line);
  out({ outcome: r.delivered ? 'ok' : 'fail', formed: true, ...settled.report, ...(mission.onReport && aggregate ? { package: { title: aggregate.package.title, outcome: aggregate.outcome, checks: aggregate.checks } } : {}), ...(formed ? { reason: formed.reason, skipped: formed.skipped } : {}), units: units.map(u => u.id),
    dissolved: r.dissolved, delivered: r.delivered, dissolveReason: r.note?.reason ?? null, ticks: r.ticks,
    elans: r.elans.map(e => ({ lease: e.lease, role: e.role, elan: e.elan, route: e.brain.route, end: e.end })), released: r.released.length });
  return r.delivered ? 0 : 1;
}

/** ELAN-CAPTAIN-DECOMPOSE — the captain's one turn: profile brains (graphs/policies/elan-captain.yaml · catalog models) over the
 *  mission line ⊕ the organ's task members ⊕ the project folder's facts → checked units ⊕ cites. The record is written to
 *  <organ>/decompositions/<stamp>.json and rides the organ line `captain.decomposed`. Under codex-only the members' brains are
 *  mapped to codex routes too (the person's only subscription). */
async function captainDecompose(stateRoot: string, spec0: import('../../kit/elan-organ/spec.js').OrganSpec, line: string, contextDir: string | null, profileOpt: string, json: boolean):
  Promise<{ error: string } | { units: import('../../kit/elan-organ/captain-decompose.js').DecomposedUnit[]; spec: import('../../kit/elan-organ/spec.js').OrganSpec; record: Record<string, unknown> }> {
  const cd = await import('../../kit/elan-organ/captain-decompose.js');
  const { parseCheck } = await import('../../copilot/goal.js');
  const { organDir } = await import('../../kit/elan-organ/store.js');
  const { lintAgentDir } = await import('../v3/agent-yaml.js');
  let voice: Awaited<ReturnType<typeof organCaptainVoice>>;
  try { voice = await organCaptainVoice(profileOpt, spec0.id); } catch (e) { return { error: (e as Error).message }; }
  const { policy, profile, members } = voice;
  const spec = Object.keys(members).length
    ? { ...spec0, members: spec0.members.map(m => (m.kind === 'task' && m.brain && members[m.brain] ? { ...m, brain: members[m.brain]! } : m)) } as typeof spec0
    : spec0;
  const context = contextDir ? cd.projectContext(resolve(contextDir), policy, line) : [];
  const prompt = cd.decomposePrompt(line, spec, context, policy);
  let turn: Awaited<ReturnType<typeof voice.complete>>;
  try { turn = await voice.complete(prompt.system, prompt.user); } catch (e) { return { error: (e as Error).message }; }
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
async function organPersonLine(stateRoot: string, row: { id: string; owner: string; parent: string | null }, from: string, kind: 'steer' | 'stop', text: string): Promise<void> {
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
  const feed = base || post ? stageFeed(mission.stageRef ?? id, { ...(project ? { project } : {}), ...(folder ? { root: folder } : {}) }, {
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

/** ELAN-WORKDIR-CONTRACT: this process's run-contract resolver for an Elan run (the child-harness organ's layout from
 *  worker-fleet.yaml · the universe and eln from src/instance — read once, never from PATH/HOME). */
async function elanWorkdirResolver() {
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

function insideGitCheckout(dir: string): boolean { return gitRepoOf(dir) !== null; }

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

const collectOpt = (v: string, prev: string[]): string[] => [...prev, v];

export function registerElanCommands(program: Command): void {
  const elan = program.command('elan').description('Elans — task agents with their own body: wake on a goal, grow organs as needed, finish by done-when, clean up, remember, sleep');
  elan.command('inquiry').description('Prepare a public inquiry brief and store contact details separately')
    .command('normalize')
    .requiredOption('--input <json>', 'Read a JSON file or an inline JSON object')
    .requiredOption('--out <dir>', 'Write the normalized inquiry to this folder')
    .option('--json', 'Print the decision and public inquiry as JSON')
    .action(async (o: { input: string; out: string; json?: boolean }) => {
      try {
        const { normalizeInquiry } = await import('../../kit/inquiry/normalize.js');
        const raw = o.input.trimStart().startsWith('{') ? o.input : readFileSync(o.input, 'utf8');
        let input: unknown;
        try { input = JSON.parse(raw); } catch { throw new Error('Inquiry input must be valid JSON.'); }
        const result = normalizeInquiry(input, o.out);
        console.log(o.json ? JSON.stringify(result) : `Inquiry decision: ${result.decision}`);
      } catch (e) {
        console.error(`eln elan inquiry normalize: ${(e as Error).message}`);
        process.exitCode = 1;
      }
    });
  elan.command('run <template>')
    .description('Start an Elan of a template (graphs/loop-agents/_templates/<template>) on one goal and wait for its result envelope')
    .requiredOption('--goal <text>', 'What to do')
    .option('--done-when <check>', 'A done-when check (repeatable · probe:<judge> = the Elan pack judge)', collectOpt, [])
    .option('--item <unit>', 'A work unit (repeatable · e.g. a PR number)', collectOpt, [])
    .option('--area <key=value>', 'An area-key value (repeatable · e.g. repo=…)', collectOpt, [])
    .option('--approve <step>', 'Approve the approval card of this workflow step (repeatable · node id, with or without «ask-»)', collectOpt, [])
    .option('--dry-run', 'Print the plan (lint · weight · units · approval cards · steps) without waking an Elan — no state is written')
    .option('--json', 'Print the result envelope as one JSON line')
    .action(async (template: string, o: { goal: string; doneWhen: string[]; item: string[]; area: string[]; approve: string[]; dryRun?: boolean; json?: boolean }) => {
      if (o.dryRun) {
        const r = await elanDryRun(template, o);
        for (const l of r.lines) (r.ok ? console.log : console.error)(l);
        process.exitCode = r.ok ? 0 : 1;
        return;
      }
      process.exitCode = await runOne(template, { ...o, json: o.json === true, reuse: null });
    });
  elan.command('contract')
    .description('ELAN-WORKDIR-CONTRACT: the workdir contract an Elan run from here would give its bodies — universe · state/config roots · repo · worktree root · the eln entry · PATH · env names · cleanup · and the validator verdict')
    .option('--run <id>', 'Run id to name the contract after', 'preview')
    .option('--body <id>', 'Also show (and validate) one body of the run')
    .option('--json', 'Print the contract (and verdicts) as one JSON line')
    .action(async (o: { run: string; body?: string; json?: boolean }) => {
      const { elanWorkdirBody, validateElanWorkdirContract, elanWorkdirRefusalLine } = await import('../../worker/workdir-contract.js');
      const { liveStateRoot } = await import('../live.js');
      const wd = await elanWorkdirResolver();
      const stateRoot = liveStateRoot();
      // the same receptor path `eln elan run` takes: minimal world (repo = this checkout) ⊕ this universe's world guide
      const cwd = process.cwd();
      const { world: minimal } = await core(stateRoot, cwd, wd.resolve('probe', cwd).universe, wd.bodyRoots);
      const world = insideGitCheckout(cwd) ? await withGuideWorkdir(stateRoot, minimal) : await plainFolderGuideWorld(stateRoot, minimal);
      const contract = wd.fromWorld(o.run, world.workdir); const policy = wd.policy;
      const runVerdict = validateElanWorkdirContract(contract, { scope: 'run', policy });
      const body = o.body ? elanWorkdirBody(contract, o.body) : null;
      const bodyVerdict = body ? validateElanWorkdirContract(body, { scope: 'body', policy, exists: existsSync }) : null;
      if (o.json) { console.log(JSON.stringify({ contract: body ?? contract, run: runVerdict, ...(bodyVerdict ? { body: bodyVerdict } : {}) })); }
      else {
        const c = body ?? contract;
        for (const l of [
          `universe ${c.universe} · state ${c.stateRoot} · config ${c.configDir} · logs ${c.logsRoot}`,
          `repo ${c.repo ?? '-'} · worktree root ${c.worktreeRoot ?? '-'} · salvage ${c.salvageRoot ?? '-'} · base ${c.base.ref}`,
          `eln (${c.eln.source}) ${c.eln.argv.join(' ')}`,
          `PATH first ${c.eln.binDir} · env ${Object.keys(c.env).sort().join(' ')}`,
          `run dir ${c.runDir} · memory ${c.memoryDir} · cleanup done→${c.cleanup.onDone} · failed→${c.cleanup.onFailed} (autopsy ${c.cleanup.autopsyMaxAgeH}h)`,
          `gate ${c.gate ? `${c.gate.tool} on ${c.gate.hosts.join(',') || (c.gate.hostRole ? `role ${c.gate.hostRole}` : 'local')}${c.gate.mode ? ` (${c.gate.mode})` : ''}` : '-'}`,
          `facts from: ${Object.entries(c.provenance).map(([k, v]) => `${k}=${v}`).join(' · ')}`,
          ...(c.missing.length ? [`unobservable: ${c.missing.map((m) => `${m.fact} (${m.why})`).join(' · ')}`] : []),
          ...(c.body ? [`body ${c.body.id} · worktree ${c.body.worktree ?? '-'} · scratch ${c.body.scratchDir} · artifacts ${c.body.artifactsDir}`] : []),
          `run: ${elanWorkdirRefusalLine(runVerdict)}`,
          ...(bodyVerdict ? [`body: ${elanWorkdirRefusalLine(bodyVerdict)}`] : []),
        ]) console.log(l);
      }
      process.exitCode = runVerdict.ok && (!bodyVerdict || bodyVerdict.ok) ? 0 : 1;
    });
  elan.command('wake <id>')
    .description('Wake a dormant (warm) Elan by id with a new goal — same memory, same area')
    .requiredOption('--goal <text>', 'What to do')
    .option('--done-when <check>', 'A done-when check (repeatable)', collectOpt, [])
    .option('--item <unit>', 'A work unit (repeatable)', collectOpt, [])
    .option('--area <key=value>', 'An area-key value (repeatable)', collectOpt, [])
    .option('--json', 'Print the result envelope as one JSON line')
    .action(async (id: string, o: { goal: string; doneWhen: string[]; item: string[]; area: string[]; json?: boolean }) => {
      const template = /^elan-(.+)-\d+$/u.exec(id)?.[1];
      if (!template) { console.error(`eln elan wake: ${id} is not an Elan id (elan-<template>-<n>)`); process.exitCode = 1; return; }
      process.exitCode = await runOne(template, { ...o, json: o.json === true, reuse: id });
    });
  elan.command('remote')
    .description('Display pending Nexus delivery and read shared Elan signals')
    .option('--retry', 'Retry pending delivery now')
    .option('--after <cursor>', 'Read signals after this Nexus cursor')
    .action(async (o: { retry?: boolean; after?: string }) => {
      const { liveStateRoot } = await import('../live.js');
      const { configuredElanRemote } = await import('./remote-client.js');
      const remote = configuredElanRemote(liveStateRoot());
      if (!remote) { console.log('Elan Nexus transport is disabled'); return; }
      try {
        if (o.retry) await remote.flush();
        if (o.after !== undefined) {
          const cursor = Number(o.after);
          if (!/^\d+$/.test(o.after) || !Number.isSafeInteger(cursor)) throw new Error('Invalid signal cursor');
          for (const row of await remote.signals(cursor)) console.log(JSON.stringify(row));
        }
      } finally {
        const display = remote.status().display;
        if (display || o.after === undefined) console.error(display ?? 'No pending Nexus delivery');
      }
    });
  elan.command('ls')
    .description('Elan instances (active · dormant · retired) of every template, or of one')
    .option('--template <name>', 'Only this template')
    .option('--json', 'JSON rows')
    .action(async (o: { template?: string; json?: boolean }) => {
      const { liveStateRoot } = await import('../live.js');
      const { ledger } = await core(liveStateRoot(), process.cwd());
      const rows = ledger.list(o.template);
      if (o.json) { console.log(JSON.stringify(rows)); return; }
      if (!rows.length) { console.log('no Elans yet'); return; }
      for (const r of rows) console.log(`${r.id}  ${r.state.padEnd(8)} g${r.generation}  ${r.weight ?? '-'}  organs ${r.steps}  ${r.reason ?? ''}  ${r.goal.slice(0, 60)}`);
    });
  elan.command('status')
    .description('ELAN-STATUS: one line per resident Elan — brain (declared → the model that answered last · why not the first route) · last tick · KPI vs target · last act or missing organ · contract defects')
    .option('--json', 'JSON rows')
    .action(async (o: { json?: boolean }) => {
      const { liveStateRoot } = await import('../live.js');
      const { residentElanRows, elanStatusLines } = await import('../../kit/elan-resident/status.js');
      const { parse } = await import('yaml');
      const { fileURLToPath } = await import('node:url');
      const agentsDir = fileURLToPath(new URL('../../../graphs/loop-agents', import.meta.url));
      const rows = residentElanRows(liveStateRoot(), agentsDir, parse);
      if (o.json) { console.log(JSON.stringify(rows)); return; }
      if (!rows.length) console.log('no resident Elans (no agent.yaml with an elan: block)');
      else for (const l of elanStatusLines(rows, Date.now())) console.log(l);
      // SUBAGENT-SCALE-OUT KPI — concurrent background subagents per session ⊕ outputs/hour (src/worker/subagent-kpi.ts)
      const kpi = await import('../../worker/subagent-kpi.js');
      const { loadSubagentScaleOutPolicy } = await import('../../worker/subagent-scale-out.js');
      const p = loadSubagentScaleOutPolicy();
      for (const k of kpi.foldSubagentKpi(kpi.readSubagentKpi(kpi.subagentKpiPath(liveStateRoot())), Date.now(), p.kpiWindowMin, p.kpiStaleMin)) console.log(kpi.formatSessionKpiLine(k));
    });
  elan.command('missing-organs')
    .description('ELAN-INTELLIGENCE-CONTRACT: organs the resident Elans needed and did not have (a breached KPI with no organ that could act) — one row per agent × organ, most frequent first; OP turns them into cells')
    .option('--since-h <hours>', 'Only rows newer than this many hours', '24')
    .option('--json', 'JSON rows')
    .action(async (o: { sinceH: string; json?: boolean }) => {
      const { liveStateRoot } = await import('../live.js');
      const { aggregateMissingOrgans, readMissingOrgans } = await import('../../kit/elan-resident/contract.js');
      const hours = Number(o.sinceH);
      if (!Number.isFinite(hours) || hours <= 0) { console.error(`eln elan missing-organs: --since-h ${o.sinceH} is not a positive number`); process.exitCode = 2; return; }
      const rows = aggregateMissingOrgans(readMissingOrgans(liveStateRoot()), Date.now() - hours * 3_600_000);
      if (o.json) { console.log(JSON.stringify(rows)); return; }
      if (!rows.length) { console.log(`no missing organs in the last ${hours}h`); return; }
      for (const r of rows) console.log(`${r.agent.padEnd(10)} ${r.organ.padEnd(28)} ×${String(r.count).padEnd(4)} kpi ${r.kpis.join(',')}  [${r.sources.join(',')}]  ${r.why.slice(0, 120)}`);
    });
  const tool = elan.command('tool').description('Probe and run declared skill tools');
  tool.command('probe')
    .option('--json', 'Print the readiness rows as JSON')
    .action(async (o: { json?: boolean }) => {
      const { skillToolCli } = await import('../../kit/skill-tool/cli.js');
      process.exitCode = await skillToolCli(o.json);
    });
  tool.command('run <id>')
    .requiredOption('--input <file|json>', 'Tool input as JSON or a JSON file')
    .option('--folder <dir>', 'Output and receipt folder (default: current directory)')
    .option('--json', 'Print the result as JSON')
    .action(async (id: string, o: { input: string; folder?: string; json?: boolean }) => {
      const { skillToolCli } = await import('../../kit/skill-tool/cli.js');
      process.exitCode = await skillToolCli(o.json, { id, ...o });
    });
  elan.command('organs')
    .description('ELAN-ORGANS: declared organs (graphs/loop-agents/_organs — goal-scoped clusters of Elans) · members · verbs · phase · captain · last memory note')
    .option('--organ <id>', 'Only this organ')
    .option('--tick', 'Run one tick per shadow organ on live facts first (decides and records only — no Elan is launched)')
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
      const { loadOrgans, liveOrganFacts, organViewLines, organViewRow, readOrganMemory, readOrganState, runOrganTick } = await import('../../kit/elan-organ/index.js');
      const stateRoot = liveStateRoot();
      const organs = loadOrgans().filter(x => !o.organ || x.name === o.organ);
      if (o.organ && !organs.length) { console.error(`eln elan organs: no organ ${o.organ}`); process.exitCode = 1; return; }
      if (o.tick) for (const x of organs) {
        if (!x.spec || x.spec.level !== 'shadow') continue; // live organs launch Elans — the live slice owns that tick
        const now = new Date();
        const { elanDecide } = await import('../../kit/elan-resident/decide.js');
        const r = await runOrganTick(x.spec, stateRoot, await liveOrganFacts(x.spec, stateRoot, now), now, { decide: (i) => elanDecide(i) });
        if (!o.json) console.log(`tick ${x.name}: ${r.line} · moves ${r.moves.length}`);
      }
      const rows = organs.map(x => organViewRow(x, readOrganState(stateRoot, x.name), readOrganMemory(stateRoot, x.name)));
      if (o.json) { console.log(JSON.stringify(rows)); return; }
      if (!rows.length) { console.log('no organs declared (graphs/loop-agents/_organs/<id>/organ.yaml)'); return; }
      for (const r of rows) for (const l of organViewLines(r)) console.log(l);
      if (rows.some(r => !r.ok)) process.exitCode = 1;
    });
  elan.command('steer <id> <text>')
    .description('A note for an active Elan from any surface — it reaches the next organ (and the live ones) at its next tick')
    .option('--from <who>', 'Who says it', 'person')
    .action(async (id: string, text: string, o: { from: string }) => {
      const { liveStateRoot } = await import('../live.js');
      const { ledger } = await core(liveStateRoot(), process.cwd());
      const row = ledger.requestNote(id, o.from, text);
      if (!row) { console.error(`eln elan steer: ${id} is not active`); process.exitCode = 1; return; }
      console.log(`${id}: noted — it reaches the Elan at its next tick`);
      await organPersonLine(liveStateRoot(), row, o.from, 'steer', text);
    });
  elan.command('rollback <template>')
    .description('Take the Elan workflow of a template back one version (its supervise tick grew it · each change has a receipt)')
    .option('--reason <text>', 'Why', 'rolled back by a person')
    .action(async (template: string, o: { reason: string }) => {
      const { liveStateRoot } = await import('../live.js');
      const { lintAgentDir } = await import('../v3/agent-yaml.js');
      const { rollbackElanGraph } = await import('./elan-graph.js');
      const lint = lintAgentDir(elanTemplateDir(template), { triggersDir: join(REPO, 'graphs', 'triggers') });
      if (!lint.ok || !lint.compiled) { console.error(`eln elan rollback: template ${template} refused — ${lint.errors.join(' · ') || 'not found'}`); process.exitCode = 1; return; }
      const { world } = await core(liveStateRoot(), process.cwd());
      const r = rollbackElanGraph(world.packRoot, template, lint.compiled.workflowText ?? '', 'person', o.reason, false, new Date());
      if (!r) { console.log(`${template}: the workflow is the template's own (v1) — nothing to roll back`); return; }
      console.log(`${template}: workflow v${r.version} = v${r.to} (${r.receipt.beforeHash} → ${r.receipt.afterHash})`);
    });
  elan.command('stop <id>')
    .description('Ask an active Elan to stop — it self-destructs at its next tick (organs stopped and cleaned · leases revoked)')
    .option('--reason <text>', 'Why', 'stopped by a person')
    .action(async (id: string, o: { reason: string }) => {
      const { liveStateRoot } = await import('../live.js');
      const { ledger } = await core(liveStateRoot(), process.cwd());
      const r = ledger.requestStop(id, o.reason);
      if (!r) { console.error(`eln elan stop: ${id} is not active`); process.exitCode = 1; return; }
      console.log(`${id}: stop requested (${o.reason}) — it ends at its next tick`);
      await organPersonLine(liveStateRoot(), r, 'person', 'stop', o.reason);
    });
}

export const elanTemplateExists = (name: string): boolean => existsSync(join(elanTemplateDir(name), 'agent.yaml'));
