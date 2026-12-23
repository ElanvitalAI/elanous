// `eln elan run|ls|wake|stop` — the human door to Elans (대표 12-02 22:4x «CLI eln elan …»). A template is
// graphs/loop-agents/_templates/<name>/agent.yaml (mode: task). This process is the Elan's core; its organs are fleet workers
// whose parent is the Elan's registry row. The world comes from the world guide when one is bound (WORLD-GUIDE-VIA-NEXUS) —
// until then the minimal world: one local organ (a child harness in its own worktree of this repo), no secrets, local memory,
// signals to the log.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { organPersonLine, registerElanOrganCommands } from './elan-organ-run.js';
import {
  core, elanDryRun, elanTemplateDir, elanWorkdirResolver, insideGitCheckout,
  plainFolderGuideWorld, REPO, runOne, withGuideWorkdir,
} from './elan-template-run.js';

export {
  applyExpiredOrganMoves, requestExpiredOrganStops, runLiveOrganCli, selectLiveOrganGeneration,
} from './elan-organ-run.js';
export type { LiveOrganMission, LiveOrganPorts } from './elan-organ-run.js';
export {
  createPrReadyJudge, elanDryRun, elanTemplateDir, elanTemplateExists, elanTemplatesDir,
  gitRepoOf, liveGraphBody, openTemplateElan, withObservedPlaces,
} from './elan-template-run.js';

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
      const graphRuns = (await import('../../graph-runner/runner.js')).sampleGraphRuns(liveStateRoot());
      if (graphRuns.unreadable) console.log(`graph runs unreadable: ${graphRuns.unreadable}`);
      for (const run of graphRuns.runs) {
        if (!run.kindUsage) continue;
        const counts = run.kindDistribution ? Object.entries(run.kindDistribution.counts).map(([kind, count]) => `${kind} ${count}`).join(' · ') : 'kind distribution unavailable';
        const other = run.kindDistribution ? Object.entries(run.kindDistribution.other).map(([kind, count]) => `${kind} ${count}`).join(', ') : '';
        const branches = run.kindUsage.hiddenDecision.branches.map(branch => `${branch.from} → ${branch.to}`).join(', ');
        console.log(`graph ${run.graphId}/${run.runId}: ${counts} · total ${run.kindUsage.total}${other ? ` · other: ${other}` : ''}${run.kindUsage.hiddenDecision.detected ? ` · conditional branch without decision node (${branches})` : ''}`);
      }
      // SUBAGENT-SCALE-OUT KPI — concurrent background subagents per session ⊕ outputs/hour (src/worker/subagent-kpi.ts)
      const kpi = await import('../../worker/subagent-kpi.js');
      const { loadSubagentScaleOutPolicy } = await import('../../worker/subagent-scale-out.js');
      const p = loadSubagentScaleOutPolicy();
      for (const k of kpi.foldSubagentKpi(kpi.readSubagentKpi(kpi.subagentKpiPath(liveStateRoot())), Date.now(), p.kpiWindowMin, p.kpiStaleMin)) console.log(kpi.formatSessionKpiLine(k));
    });
  elan.command('withdraw <ledger> [ids...]')
    .description('Take open orders back from a prescription ledger (an organ id or guardian) · nothing ran, so nothing counts as failed')
    .option('--council', 'Every open order the councils wrote')
    .requiredOption('--by <seat>', 'who takes them back').requiredOption('--why <text>', 'why')
    .action(async (ledger: string, ids: string[], o: { council?: boolean; by: string; why: string }) => {
      if (!ids.length === !o.council) throw new Error('name the orders, or give --council');
      const { liveStateRoot } = await import('../live.js');
      const { withdrawRx } = await import('../../kit/elan-ledger/index.js');
      const { isCouncilRx } = await import('../../kit/council-acts/index.js');
      const [family, vars] = ledger === 'guardian' ? ['guardian', {}] as const : ['organ', { organ: ledger }] as const;
      const out = withdrawRx(liveStateRoot(), family, vars, r => o.council ? isCouncilRx(r.id) : ids.includes(r.id), o.by, o.why, new Date());
      console.log(JSON.stringify({ ledger, withdrawn: out }));
    });
  // KNOB-FREEZE-HOST-LOSS (OP 12-14 14:4x): the knob ledger's read ⊕ the parent's unfreeze door (the freeze Rx names knob.freeze_door ·
  // until now nothing wrote the decision row and a frozen stage waited out its TTL — land cap 0 for two hours with 74 slots of room).
  const knob = elan.command('knob').description('Knob ledger ({stateRoot}/elan/<elan>/knobs.jsonl · kit/elan-ledger): ls · set · unfreeze');
  knob.command('ls')
    .description('The newest row per knob of one Elan — status · from→to · at · why (frozen ones first)')
    .option('--elan <elan>', 'Elan ledger to read', 'GUARDIAN')
    .option('--frozen', 'Only knobs frozen now')
    .option('--json', 'JSON rows')
    .action(async (o: { elan: string; frozen?: boolean; json?: boolean }) => {
      const { liveStateRoot } = await import('../live.js');
      const el = await import('../../kit/elan-ledger/index.js');
      const p = el.loadElanLedgerPolicy(); const now = new Date(); const elanId = o.elan.toUpperCase();
      const rows = el.readKnobs(el.knobPath(liveStateRoot(), elanId, p)).filter(r => r.elan === elanId);
      const { FINISHER_KNOB, FINISHER_RESOLVE_KNOB, finisherConcurrencyPolicy, finisherResolvePolicy } = await import('../../land-graph/finisher-knob.js');
      const last = new Map<string, (typeof rows)[number]>();
      for (const r of rows) { const prev = last.get(r.knob); if (!prev || r.at >= prev.at) last.set(r.knob, r); }
      const out = [...last.values()].map(r => ({ ...r, frozenNow: !!el.activeFreeze(rows, elanId, r.knob, now, p.knob.freezeTtlMin) }))
        .filter(r => !o.frozen || r.frozenNow);
      for (const [knobName, policyOf] of [[FINISHER_KNOB, finisherConcurrencyPolicy], [FINISHER_RESOLVE_KNOB, finisherResolvePolicy]] as const) {
        if (elanId !== 'GUARDIAN' || o.frozen || last.has(knobName)) continue;
        const { fallback, clamp } = policyOf();
        out.push({ kind: 'knob', id: knobName, elan: elanId, knob: knobName, status: 'kept',
          from: fallback, to: fallback, clamp, reason: 'YAML default', at: '', verify_at: '', revert_if: '', frozenNow: false });
      }
      out.sort((a, b) => Number(b.frozenNow) - Number(a.frozenNow) || a.knob.localeCompare(b.knob));
      if (o.json) { console.log(JSON.stringify(out)); return; }
      if (!out.length) { console.log(o.frozen ? `no frozen knob (${elanId})` : `no knob rows (${elanId})`); return; }
      for (const r of out) console.log(`${r.frozenNow ? '❄' : ' '} ${r.knob} · ${r.status} · ${r.from}→${r.to} · ${r.at || 'default'} · ${(r.why ?? r.reason).slice(0, 140)}`);
    });
  knob.command('set <knob> <value> <reason>')
    .description('Set a GUARDIAN land finisher or OP policy knob (op-decide.* · op-mandate.*) and record the reason')
    .option('--verify-after <duration>', 'verification window in minutes, e.g. 60m')
    .option('--revert-if <predicate>', 'predicate on a finisher KPI')
    .action(async (name: string, value: string, reason: string, opts: { verifyAfter?: string; revertIf?: string }) => {
      const { liveStateRoot } = await import('../live.js');
      const { FINISHER_KNOBS, setFinisherKnob } = await import('../../land-graph/finisher-knob.js');
      try {
        if (/^op-(decide|mandate)\./u.test(name)) {
          if (opts.verifyAfter || opts.revertIf || !value.trim()) throw new Error('OP knobs require a value and do not use finisher verification');
          const { setOpKnob } = await import('../../kit/op-decide/knobs.js');
          const row = await setOpKnob(liveStateRoot(), name, Number(value), reason);
          console.log(`${row.knob} · ${row.from}→${row.to} · ${row.reason}`);
          return;
        }
        if (!FINISHER_KNOBS[name]) throw new Error(`Unknown writable GUARDIAN knob: ${name} (writable: ${Object.keys(FINISHER_KNOBS).join(' · ')})`);
        const duration = opts.verifyAfter;
        if (duration && !/^\d+m$/.test(duration)) throw new Error('--verify-after must be minutes, e.g. 60m');
        const row = setFinisherKnob(liveStateRoot(), name, Number(value), reason, new Date(), { afterMin: duration ? Number(duration.slice(0, -1)) : undefined, revertIf: opts.revertIf });
        console.log(`${row.knob} · ${row.from}→${row.to} · ${row.reason}`);
      } catch (e) {
        console.error(e instanceof Error ? e.message : String(e));
        process.exitCode = 1;
      }
    });
  knob.command('unfreeze <elan> <knob>')
    .description('The parent decision door (knob.freeze_door): one kept row lifts a live freeze — --by (the parent chain) and --why are required')
    .requiredOption('--by <seat>', 'who decides (the succession tail · elan-ledger.yaml rx)')
    .requiredOption('--why <text>', 'the decision and its cause (written on the row)')
    .option('--json', 'JSON row')
    .action(async (elanId: string, knobName: string, o: { by: string; why: string; json?: boolean }) => {
      const { liveStateRoot } = await import('../live.js');
      const el = await import('../../kit/elan-ledger/index.js');
      const p = el.loadElanLedgerPolicy(); const id = elanId.toUpperCase(); const file = el.knobPath(liveStateRoot(), id, p);
      let row;
      try { row = el.knobUnfreeze(el.readKnobs(file), { elan: id, knob: knobName, by: o.by, why: o.why }, new Date(), p); }
      catch (e) { console.error(`✗ ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; return; }
      el.appendKnob(file, [row]);
      if (o.json) console.log(JSON.stringify(row));
      else console.log(`✓ ${row.knob} of ${id} unfrozen by ${o.by.toUpperCase()} · ${row.at} · ${row.why}`);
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
  registerElanOrganCommands(elan);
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
