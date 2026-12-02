// `eln elan run|ls|wake|stop` — the human door to Elans (대표 12-02 22:4x «CLI eln elan …»). A template is
// graphs/loop-agents/_templates/<name>/agent.yaml (mode: task). This process is the Elan's core; its organs are fleet workers
// whose parent is the Elan's registry row. The world comes from the world guide when one is bound (WORLD-GUIDE-VIA-NEXUS) —
// until then the minimal world: one local organ (a child harness in its own worktree of this repo), no secrets, local memory,
// signals to the log.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Command } from 'commander';

const REPO = resolve(import.meta.dir, '..', '..', '..');
export const elanTemplatesDir = (repo = REPO): string => join(repo, 'graphs', 'loop-agents', '_templates');

/** Env names an organ keeps after sanitize in the minimal world (a process needs these to start; nothing else is inherited). */
const MINIMAL_ENV_KEEP = ['PATH', 'HOME', 'USER', 'LANG', 'TERM', 'TMPDIR', 'SHELL']; // not-policy: the OS process minimum
const LOCAL_ORGAN = 'child-harness'; // not-policy: the one organ a bare git checkout can grow without a federation

async function core(stateRoot: string, cwd: string) {
  const { minimalWorld } = await import('./world.js');
  const { createElanLedger } = await import('./elan-ledger.js');
  const world = minimalWorld({ stateRoot, localOrgan: LOCAL_ORGAN, cwd, universe: 'prod', envKeep: MINIMAL_ENV_KEEP });
  return { world, ledger: createElanLedger(world.ledgerRoot, () => new Date()) };
}

/** The plan a run would follow — template lint · weight · matched recipes · work units · the workflow's approval cards and steps.
 *  Reads the template only: no world, no ledger, no organ, no state write. */
export async function elanDryRun(template: string, opts: { goal: string; doneWhen: string[]; item: string[] }, repo = REPO): Promise<{ ok: boolean; lines: string[] }> {
  const { lintAgentDir } = await import('../v3/agent-yaml.js');
  const { weighJob } = await import('./elan-life.js');
  const { parseElanPack, parseElanWorkflow, recipesFor, approvalCardOf, workUnitsOf, skillOf } = await import('./elan-pack.js');
  const lint = lintAgentDir(join(elanTemplatesDir(repo), template), { triggersDir: join(repo, 'graphs', 'triggers') });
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
      : n.recipe === 'handler:elan-skill' ? `skill ${skillOf(n)}` : n.recipe === 'handler:elan-done-when' ? 'done-when judge' : n.recipe;
    lines.push(`  ${String(step).padStart(2)}. ${n.nodeId} — ${what}`);
    const e = wf.graph.edges.find(x => x.from === node);
    node = e && 'map' in e && e.map ? (e.map as Record<string, string>).ok : undefined;
  }
  return { ok: doneWhen.length > 0, lines };
}

async function runOne(template: string, opts: { goal: string; doneWhen: string[]; item: string[]; area: string[]; reuse: string | null; json: boolean; approve?: string[] }): Promise<number> {
  const { lintAgentDir } = await import('../v3/agent-yaml.js');
  const { liveStateRoot } = await import('../live.js');
  const { startElan } = await import('./elan-life.js');
  const { createWorkerFleet } = await import('../../worker/fleet.js');
  const { createChildHarnessFleetDriver } = await import('../../worker/fleet-child-harness.js');
  const { WorkerRegistryStore } = await import('../../nexus/worker-registry/store.js');
  const { nexusRootDir } = await import('../../nexus/paths.js');
  const { createSqliteGraphMemoryPort } = await import('../../graph-runner/memory-scopes.js');
  const dir = join(elanTemplatesDir(), template);
  const lint = lintAgentDir(dir, { triggersDir: join(REPO, 'graphs', 'triggers') });
  if (!lint.present) { console.error(`eln elan: no template ${template} (${elanTemplatesDir()})`); return 1; }
  if (!lint.ok || !lint.compiled) { console.error(`eln elan: template ${template} refused — ${lint.errors.join(' · ')}`); return 1; }
  const cwd = process.cwd();
  if (!insideGitCheckout(cwd)) { console.error('eln elan: the minimal world grows a child-harness organ in a worktree — run inside a git checkout'); return 1; }
  const stateRoot = liveStateRoot();
  const { world } = await core(stateRoot, cwd);
  const store = new WorkerRegistryStore(join(nexusRootDir(), 'worker-registry.sqlite'));
  try {
    const fleet = createWorkerFleet({ store, drivers: [createChildHarnessFleetDriver()] });
    const area: Record<string, string> = {};
    for (const kv of opts.area) { const i = kv.indexOf('='); if (i > 0) area[kv.slice(0, i)] = kv.slice(i + 1); }
    const h = await startElan({ goal: opts.goal, doneWhen: opts.doneWhen, items: opts.item, area, owner: 'cli', reuse: opts.reuse }, {
      template: lint.compiled, fleet, worldGuide: null, minimalWorld: () => world,
      memoryPort: (w) => createSqliteGraphMemoryPort({ root: w.memory.root, identity: { memberId: w.memory.tenant, universe: w.memory.universe, provenance: w.memory.universe === 'prod' ? 'real' : w.memory.universe === 'replay' ? 'replay' : 'sim' } }),
      secrets: () => null, skills: () => null, env: process.env,
      // approval cards: the steps the person named with --approve (node id, with or without «ask-») · any other card stops the run
      approval: { ask: async (c) => ((opts.approve ?? []).some(a => a === c.node || `ask-${a}` === c.node) ? 'approved' : null) }, now: () => new Date(), judge: prReadyJudge,
      sleep: (ms) => new Promise(r => setTimeout(r, ms)),
      log: (event, data) => { try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('loops.elan', event, data); } catch { /* logging never blocks */ } },
      holder: `cli-${process.pid}-${randomUUID().slice(0, 8)}`,
    });
    if ('refused' in h) { console.error(`eln elan: refused — ${h.refused}`); return 1; }
    process.on('SIGINT', () => h.stop('SIGINT'));
    const r = await h.done;
    if (opts.json) console.log(JSON.stringify(r));
    else console.log(`${r.id} ${r.verdict} · ${r.weight} · organs ${r.steps} · ticks ${r.ticks} · ${r.reason} · world ${r.world.name} · residue ${r.cleanse.residue.length}${r.needsApproval.length ? ` · needs approval: ${r.needsApproval.join(' · ')}` : ''}`);
    return r.verdict === 'done' ? 0 : 1;
  } finally { store.close(); }
}

/** A git checkout (main tree or worktree) holds a `.git` entry here or in a parent — read from the file system, no child. */
function insideGitCheckout(dir: string): boolean {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return true;
    if (dirname(d) === d) return false;
  }
}

/** probe:pr-ready on a PR-number unit = the PR is not a draft any more (gh · one read per check) — the pack judge for other units. */
async function prReadyJudge(check: string, ctx: Parameters<import('./elan-life.js').DoneWhenJudge>[1]): Promise<{ ok: boolean | null; evidence: string }> {
  const { defaultDoneWhenJudge } = await import('./elan-life.js');
  if (check !== 'probe:pr-ready' || !/^\d{1,7}$/u.test(ctx.unit)) return defaultDoneWhenJudge(check, ctx);
  const { runGhCliWithResultAsync } = await import('../../git-fs/gh-cli.js');
  const r = await runGhCliWithResultAsync(['pr', 'view', ctx.unit, '--json', 'isDraft', '-q', '.isDraft']);
  const draft = r.stdout.toString('utf8').trim();
  if (!r.ok) return { ok: null, evidence: `gh pr view ${ctx.unit}: ${r.refused ?? r.stderr.toString('utf8').split('\n')[0]}` };
  return { ok: draft === 'false', evidence: `PR ${ctx.unit} isDraft=${draft}` };
}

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
      const lint = lintAgentDir(join(elanTemplatesDir(), template), { triggersDir: join(REPO, 'graphs', 'triggers') });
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

export const elanTemplateExists = (name: string): boolean => existsSync(join(elanTemplatesDir(), name, 'agent.yaml'));
