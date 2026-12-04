// `eln elan run|ls|wake|stop` — the human door to Elans (대표 12-02 22:4x «CLI eln elan …»). A template is
// graphs/loop-agents/_templates/<name>/agent.yaml (mode: task). This process is the Elan's core; its organs are fleet workers
// whose parent is the Elan's registry row. The world comes from the world guide when one is bound (WORLD-GUIDE-VIA-NEXUS) —
// until then the minimal world: one local organ (a child harness in its own worktree of this repo), no secrets, local memory,
// signals to the log.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Command } from 'commander';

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

async function withGuideWorkdir(stateRoot: string, world: import('./world.js').ElanWorld): Promise<import('./world.js').ElanWorld> {
  try {
    const { worldDbPath } = await import('../../nexus/world/store.js');
    if (!existsSync(worldDbPath(stateRoot))) return world;
    const { GuideStore } = await import('../../nexus/world/guide/store.js');
    const { overlayGuideWorkdir } = await import('./world.js');
    const s = new GuideStore(stateRoot);
    try {
      const g = s.latest();
      return g?.model.workdir ? overlayGuideWorkdir(world, { version: g.version, adapter: g.adapter, workdir: g.model.workdir }) : world;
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
function liveGraphBody(stateRoot: string): import('./elan-life.js').ElanGraphBodyPort {
  return async ({ elan, unit, ask, graph, world, workdir, attempt }) => {
    const { runHarnessBody } = await import('../../kit/elan-mission/harness-body.js');
    const supervisorUp = await runDoctorUp(stateRoot);
    const r = await runHarnessBody({ graph, root: join(stateRoot, 'elans', elan), runId: `${elan}-${unit.replace(/[^A-Za-z0-9-]+/gu, '-').slice(0, 40)}-a${attempt}`, ask,
      context: { unit, world: { name: world.name, organs: world.organs, locations: world.locations, secrets: world.secrets }, ...(workdir ? { workdir } : {}) },
      supervisorUp, elan });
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

async function runOne(template: string, opts: { goal: string; doneWhen: string[]; item: string[]; area: string[]; reuse: string | null; json: boolean; approve?: string[] }): Promise<number> {
  const area: Record<string, string> = {};
  for (const kv of opts.area) { const i = kv.indexOf('='); if (i > 0) area[kv.slice(0, i)] = kv.slice(i + 1); }
  // ELAN-HINT-FREE-KPI: what the person handed in outside the world (approvals) — area keys and steer notes the Elan adds itself
  const hints = (opts.approve ?? []).map((a) => ({ kind: 'approval' as const, from: 'cli', text: a }));
  const opened = await openTemplateElan(template, { goal: opts.goal, doneWhen: opts.doneWhen, items: opts.item, area, owner: 'cli', reuse: opts.reuse, hints }, { approve: opts.approve ?? [] });
  if ('refused' in opened) { console.error(`eln elan: ${opened.refused}`); return 1; }
  const h = opened.handle;
  try {
    process.on('SIGINT', () => h.stop('SIGINT'));
    const r = await h.done;
    if (opts.json) console.log(JSON.stringify(r));
    else console.log(`${r.id} ${r.verdict} · ${r.weight} · organs ${r.steps} · ticks ${r.ticks} · ${r.reason} · world ${r.world.name} · residue ${r.cleanse.residue.length}${r.needsApproval.length ? ` · needs approval: ${r.needsApproval.join(' · ')}` : ''}`);
    return r.verdict === 'done' ? 0 : 1;
  } finally { opened.close(); }
}

/** Start one Elan of a template on this checkout — the one path `eln elan run` and a live organ (kit/elan-organ live.ts) take:
 *  lint the template · the minimal world ⊕ this universe's world guide · the one assignment door on its organs · its own ledger
 *  claim (lease) · its own memory · the workdir contract read from the world. `model` = the brain the organ chose (fleet
 *  params.model on the `eln-model` runtime · claude:/agy: = their ACP subscription) · null = the runtime default. */
export async function openTemplateElan(template: string, req: import('./elan-life.js').ElanRequest, opts: { approve?: readonly string[]; model?: string | null; cwd?: string; approval?: import('./elan-life.js').ApprovalPort } = {}):
  Promise<{ readonly handle: import('./elan-life.js').ElanHandle; close(): void } | { readonly refused: string; readonly busy?: boolean; readonly permanent?: boolean }> {
  const { lintAgentDir } = await import('../v3/agent-yaml.js');
  const { liveStateRoot } = await import('../live.js');
  const { startElan } = await import('./elan-life.js');
  const { createWorkerFleet } = await import('../../worker/fleet.js');
  const { createChildHarnessFleetDriver } = await import('../../worker/fleet-child-harness.js');
  const { WorkerRegistryStore } = await import('../../nexus/worker-registry/store.js');
  const { nexusRootDir } = await import('../../nexus/paths.js');
  const { createSqliteGraphMemoryPort } = await import('../../graph-runner/memory-scopes.js');
  const dir = elanTemplateDir(template);
  const lint = lintAgentDir(dir, { triggersDir: join(REPO, 'graphs', 'triggers') });
  // permanent = no retry can change it (a missing or broken template · a code body outside a checkout): the organ asks its owner once
  // instead of spending runs on it (ELAN-BODY-NO-GIT-WORKDIR · DOOR-PERMANENT-REFUSAL)
  if (!lint.present) return { refused: `no template ${template} (${elanTemplatesDir()})`, permanent: true };
  if (!lint.ok || !lint.compiled) return { refused: `template ${template} refused — ${lint.errors.join(' · ')}`, permanent: true };
  const cwd = opts.cwd ?? process.cwd();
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
  const { world: minimal } = await core(stateRoot, cwd, wd.resolve('probe', cwd).universe, wd.bodyRoots);
  // a plain folder is no repo: the world names none (the body works in its own contract dir)
  const world = inCheckout ? await withGuideWorkdir(stateRoot, minimal) : await plainFolderGuideWorld(stateRoot, minimal);
  const store = new WorkerRegistryStore(join(nexusRootDir(), 'worker-registry.sqlite'));
  try {
    // WORKER-UNIFY-ONE-DOOR — the organs an Elan grows go through the one assignment door (brain pick · cell lease · row).
    const door = (() => {
      const { fleetDoor, liveAssignParts } = require('../../worker/assign.js') as typeof import('../../worker/assign.js');
      const parts = liveAssignParts();
      return parts.policy ? fleetDoor({ policy: parts.policy, store: parts.store, silenceMin: parts.silenceMin, now: () => Date.now() }) : undefined;
    })();
    const base = createWorkerFleet({ store, drivers: [createChildHarnessFleetDriver()], ...(door ? { door } : {}) });
    // the organ's brain choice rides every organ this Elan grows: params.model (the registry row · the door's lease row) ⊕ the run
    // contract's ELANOUS_LLM_MODEL (the body's `eln agent` model — child-harness argv has no --model; 12-04 gcp4: the `eln-model`
    // runtime argv puts --provider before `agent`, which `eln` refuses) — never a raw vendor CLI (claude:/agy: = their ACP adapter)
    const model = opts.model?.trim() || null;
    const fleet: typeof base = model ? { ...base, spawn: (r) => base.spawn({ ...r, params: { ...(r.params ?? {}), model } }) } : base;
    const approve = opts.approve ?? [];
    const h = await startElan(req, {
      template: lint.compiled, fleet, worldGuide: null, minimalWorld: () => world,
      memoryPort: (w) => createSqliteGraphMemoryPort({ root: w.memory.root, identity: { memberId: w.memory.tenant, universe: w.memory.universe, provenance: w.memory.universe === 'prod' ? 'real' : w.memory.universe === 'replay' ? 'replay' : 'sim' } }),
      secrets: () => null, skills: () => null, env: process.env,
      // approval cards: the steps the person named with --approve (node id, with or without «ask-») · any other card stops the run
      // (an organ part's cards go through the organ's ask desk instead — one ask per question for the whole organ · ELAN-ORGAN-ASK-DEDUPE)
      approval: opts.approval ?? { ask: async (c) => (approve.some(a => a === c.node || `ask-${a}` === c.node) ? 'approved' : null) }, now: () => new Date(), judge: prReadyJudge,
      sleep: (ms) => new Promise(r => setTimeout(r, ms)),
      log: (event, data) => { try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('loops.elan', event, data); } catch { /* logging never blocks */ } },
      holder: `cli-${process.pid}-${randomUUID().slice(0, 8)}`,
      // the contract is read from the world (receptor) — never from goal text or PATH
      workdir: { policy: wd.policy, resolve: ({ id, world: w }) => { const c = wd.fromWorld(id, w.workdir); return model ? { ...c, env: { ...c.env, ELANOUS_LLM_MODEL: model } } : c; } },
      graphBody: liveGraphBody(stateRoot),
    });
    if ('refused' in h) { store.close(); return { refused: `refused — ${h.refused}`, ...(h.busy ? { busy: true } : {}) }; }
    let closed = false;
    const close = (): void => { if (!closed) { closed = true; store.close(); } };
    void h.done.finally(close).catch(() => undefined);
    return { handle: h, close };
  } catch (e) { store.close(); throw e; }
}

/** `eln elan organs --run <id> --units <file>` — one live organ from its unit list to dissolution (kit/elan-organ live.ts). */
async function runLiveOrganCli(id: string, unitsFile: string | undefined, maxTicks: number): Promise<number> {
  const { liveStateRoot } = await import('../live.js');
  const { loadOrgans, driveLiveOrgan } = await import('../../kit/elan-organ/index.js');
  const { liveOrganDeps } = await import('../../kit/elan-organ/live-wiring.js');
  const organ = loadOrgans().find(x => x.name === id);
  if (!organ?.spec) { console.error(`eln elan organs --run: ${organ ? `organ ${id} refused — ${organ.errors.join(' · ')}` : `no organ ${id}`}`); return 1; }
  if (organ.spec.level !== 'live') { console.error(`eln elan organs --run: organ ${id} is level ${organ.spec.level} — only a live organ starts Elans`); return 1; }
  if (!unitsFile || !existsSync(unitsFile)) { console.error('eln elan organs --run: --units <file> (a JSON array of {id, role, goal}) is required'); return 2; }
  let units: { id: string; role?: string; goal: string; files?: string[] }[];
  try { units = JSON.parse(readFileSync(unitsFile, 'utf8')) as typeof units; } catch (e) { console.error(`eln elan organs --run: ${unitsFile}: ${(e as Error).message}`); return 2; }
  if (!Array.isArray(units) || units.some(u => typeof u?.id !== 'string' || typeof u?.goal !== 'string')) { console.error('eln elan organs --run: every unit needs id and goal'); return 2; }
  const deps = await liveOrganDeps(organ.spec, liveStateRoot(), { print: (l) => console.log(l) });
  const r = await driveLiveOrgan({ spec: organ.spec, units, maxTicks: Number.isFinite(maxTicks) && maxTicks > 0 ? maxTicks : 200, tickEveryMs: 15_000 }, deps);
  console.log(`${id}: ${r.dissolved ? `dissolved · ${r.note?.reason}` : `not dissolved after ${r.ticks} ticks`} · Elans ${r.elans.map(e => `${e.role}=${e.elan}@${e.brain.route}:${e.end}`).join(' ')} · package ${r.aggregates.at(-1)?.outcome ?? '-'} · ${r.delivered ? 'delivered' : 'not delivered'}`);
  return r.delivered ? 0 : 1;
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

/** A git checkout (main tree or worktree) holds a `.git` entry here or in a parent — read from the file system, no child. */
function insideGitCheckout(dir: string): boolean {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return true;
    if (dirname(d) === d) return false;
  }
}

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
  elan.command('organs')
    .description('ELAN-ORGANS: declared organs (graphs/loop-agents/_organs — goal-scoped clusters of Elans) · members · verbs · phase · captain · last memory note')
    .option('--organ <id>', 'Only this organ')
    .option('--tick', 'Run one tick per shadow organ on live facts first (decides and records only — no Elan is launched)')
    .option('--json', 'JSON rows')
    .option('--run <id>', 'ELAN-ORGAN-LIVE-STARTELAN: run one live organ to dissolution on the units of --units — real task Elans through the assignment door (prints organ-event@1 lines · recording = <state>/elan/organs/<id>/events-g<n>.jsonl)')
    .option('--units <file>', 'With --run: a JSON array of {id, role, goal, files?} (the organ\'s source)')
    .option('--max-ticks <n>', 'With --run: tick limit', '200')
    .action(async (o: { organ?: string; tick?: boolean; json?: boolean; run?: string; units?: string; maxTicks: string }) => {
      if (o.run) { process.exitCode = await runLiveOrganCli(o.run, o.units, Number(o.maxTicks)); return; }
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
      if (!ledger.requestNote(id, o.from, text)) { console.error(`eln elan steer: ${id} is not active`); process.exitCode = 1; return; }
      console.log(`${id}: noted — it reaches the Elan at its next tick`);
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
    });
}

export const elanTemplateExists = (name: string): boolean => existsSync(join(elanTemplateDir(name), 'agent.yaml'));
