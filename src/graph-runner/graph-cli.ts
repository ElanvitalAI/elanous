import { CHILD_CHECKPOINT_ENV, runCheckpointedChildGraph } from '../worker/child-harness-checkpoint.js';
import { registerGraphPlayCommand } from '../graph-v2/play/play-cli.js';
import { requiresTrustedApprovalResume } from './capability-providers/app-build-publish-approval.js';
import type { Command } from 'commander';
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readGraphFile } from '../graph-v2/graph-document.js';
import { psProcessStartMs } from '../process/ps-start.js';
import { writeStdoutJson } from '../cli/stdout-json.js';
import { lintGraphShape, loadGraphShapePolicy } from '../graph-wizard/graph-shape.js';
import { lintFailureReasonsYaml, loadFailureReasonPolicy } from '../graph-wizard/failure-reason-lint.js';
import { diffWaitBaseline, lintWaitReasonsYaml, readWaitBaseline } from '../graph-wizard/wait-reason-lint.js';
import { defaultGraphsDir } from '../self-implement/graph-templates.js';
import type { GraphVariantPlan } from '../self-implement/graph-variant.js';
import { debug } from '../debug/log.js';
import { decideGraphApproval, graphRunAlive, lastJsonObject, latestGraphRun, lookupGraphRuns, listGraphRunRows, manageGraphRun, readGraphRun, runGraph, type GraphRunOptions, type GraphRunState } from './runner.js';
import { defaultCapabilityRegistryForGraph } from './plugin-graph-providers.js';
import { GraphProviderInstallError } from '../plugins/install/plugin-install.js';
import { importN8nExecuteWorkflow } from '../graph-v2/n8n-import.js';
import { resolveGraphUnit } from '../self-implement/graph-unit-resolver.js';
import { findGraphFile } from './graph-file-lookup.js';
import { loadGraphPluginFromDir } from './graph-manifest-loader.js';
import { watchGraphRunEvents } from './graph-run-event-ledger.js';
import {
  listGraphExternalSubscriptions,
  saveGraphExternalSubscription,
  saveGraphRunMsgSubscriber,
  type GraphExternalSubscriptionChannel,
} from './graph-run-msg-subscriptions.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { KNOWN_ISSUE_ROUTE } from './release-known-issue-waiver.js';
import { resolveGraphCliVerifiedOwner, isRememberUnit, rememberIdentity, rememberUnit } from './graph-cli-owner.js';
import { ApprovalPresentationUnavailableError, withCliAppBuildApprovalProvider } from './app-build/cli-publish-approval-provider.js';
import { genericResumeApprovalRefusal, interruptedApprovalVisit, savedAppBuildApprovalResumeInput, savedAppBuildApprovalStartInput } from './app-build/cli-publish-approval-resume.js';
import { graphTick, type GraphTickOptions, type GraphTickResult } from './graph-tick.js';
import {
  getActiveGraphVersion,
  loadGraphPublishPolicy,
  publishGraphVersion,
  readGraphPublishLedger,
  rollbackGraphVersion,
  rollbackOperationsGraphsFromWeave,
  switchOperationsGraphsToWeave,
} from './graph-publish.js';
import { readSpacePolicyLock, readSpacePolicyLockHistory, setSpacePolicyLock, spacePolicyLockPath, type SpacePolicyLock } from '../graph-v2/space-scope-lock.js';
import { applyCanvasEdit, hasCanvasHistory, pinActiveGraph, readCanvasApplyHistory, rollbackCanvas } from '../graph-v2/author/apply-history.js';
import { freezeDoor, proposalDigest } from '../graph-v2/author/weave-freeze-door.js';
import {
  emitGraphDesignEvent,
  emitGraphLoopEvent,
  emitGraphPublishEvent,
  emitPluginBundleEvent,
  loadGraphObsCategoriesPolicy,
} from './graph-obs-categories.js';

/** One scheduled occurrence starts one graph. The key is the scheduler node plus the occurrence boundary. */
export function scheduledGraphTickOptions(fire: { nodeId: string; scheduledAt: number }, deps: GraphTickOptions['deps']): GraphTickOptions {
  const scheduledAt = new Date(fire.scheduledAt).toISOString();
  return {
    startIfIdle: true,
    triggerId: `schedule:${fire.nodeId}`,
    dedupeKey: `${fire.nodeId}@${scheduledAt}`,
    input: { schedule: { nodeId: fire.nodeId, scheduledAt } },
    deps,
  };
}

export async function runScheduledGraphTick(
  graphFile: string,
  fire: { nodeId: string; scheduledAt: number },
  deps: GraphTickOptions['deps'],
  tick: (path: string, options: GraphTickOptions) => Promise<GraphTickResult> = graphTick,
): Promise<GraphTickResult> {
  return tick(graphFile, scheduledGraphTickOptions(fire, deps));
}



export function registerGraphCommands(program: Command, runsDeps: {
  root?: string; processStartMs?: (pid: number) => number | null; graphRoots?: string[];
  runBash?: NonNullable<GraphRunOptions['deps']>['runBash'];
  callLLM?: NonNullable<GraphRunOptions['deps']>['callLLM'];
  capabilityProviders?: NonNullable<GraphRunOptions['deps']>['capabilityProviders'];
  ownerDeps?: Parameters<typeof resolveGraphCliVerifiedOwner>[2];
  approvalTerminal?: Pick<Parameters<typeof withCliAppBuildApprovalProvider>[1], 'presentUrl' | 'transport'>;
  wizard?: import('../graph-wizard/generate.js').GraphWizardDeps;
} = {}): void {
  const graph = program.command('graph').description('Run a declared command graph or inspect its latest run');
  graph.command('weave [file]')
    .description('Show an old graph as Weave, compare what the engine gets, or write the Weave to a new file')
    .option('--check', 'Compare the rewritten graph')
    .option('--all', 'Check every operations graph')
    .option('--switch', 'After the whole inventory is green, move every old graph to its .weave.yaml file')
    .option('--rollback', 'Restore every old graph recorded by the last fleet switch')
    .option('--out <path>', 'Write it to this new file, only when the engine gets the same')
    .action(async (file: string | undefined, opts: { check?: boolean; all?: boolean; switch?: boolean; rollback?: boolean; out?: string }) => {
      try {
        const { weaveFromOldForm, checkWeaveFiles, operationsGraphFiles, writeWeaveFile } = await import('../graph-v2/from-old-form.js');
        if (opts.all) {
          const roots = file ? [resolve(file)] : [resolve('graphs'), resolve('plugins')];
          if (opts.rollback) {
            const result = rollbackOperationsGraphsFromWeave({ root: runsDeps.root });
            console.log(JSON.stringify(result));
            if (!result.ok) process.exitCode = 1;
            return;
          }
          if (opts.switch) {
            const result = switchOperationsGraphsToWeave({
              files: operationsGraphFiles(roots),
              check: files => checkWeaveFiles(files, { classifyNonGraphs: true }).map(row => ({ ...row })),
              convert: filePath => weaveFromOldForm(readFileSync(filePath, 'utf8')).text,
              root: runsDeps.root,
            });
            console.log(JSON.stringify(result));
            if (!result.ok) process.exitCode = 1;
            return;
          }
          const rows = checkWeaveFiles(operationsGraphFiles(roots), { classifyNonGraphs: true });
          const words = new Map<string, number>();
          for (const row of rows) {
            console.log(JSON.stringify(row));
            for (const item of row.notCarried) words.set(item.word, (words.get(item.word) ?? 0) + 1);
          }
          const same = rows.filter(row => row.status === 'same').length;
          const refused = rows.filter(row => row.status === 'refused').length;
          const different = rows.filter(row => row.status === 'different').length;
          console.log(JSON.stringify({ same, refused, different,
            other: rows.filter(row => row.status === 'other').length,
            missing: [...words].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])) }));
          if (!same || refused || different) process.exitCode = 1;
        } else {
          if (!file) throw new Error('file is required unless --all is given');
          if (opts.check || opts.out) {
            const row = opts.out ? writeWeaveFile(file, opts.out) : checkWeaveFiles([file])[0]!;
            console.log(JSON.stringify(row));
            if (row.status !== 'same') process.exitCode = 1;
          } else {
            const result = weaveFromOldForm(readFileSync(file, 'utf8'));
            process.stdout.write(result.text);
            if (result.notCarried.length) console.error(JSON.stringify({ notCarried: result.notCarried }));
          }
        }
      } catch (error) {
        console.error(`graph weave: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  registerGraphPlayCommand(graph, runsDeps.root);
  graph.command('lint <file>')
    .description('Warn about graph shape choices without changing the graph')
    .option('--json', 'Print warnings as JSON')
    .action(async (file: string, opts: { json?: boolean }) => {
      try {
        const yaml = readFileSync(resolve(file), 'utf8');
        const loaded = loadGraphShapePolicy();
        if (!loaded.policy) throw new Error(loaded.errors.join('; '));
        const shape = lintGraphShape(yaml, loaded.policy);
        // FAILURE-REASON: a failure path without a reason source is an error (exit 1), not advisory
        const reasonPolicy = loadFailureReasonPolicy();
        if (!reasonPolicy.policy) throw new Error(reasonPolicy.errors.join('; '));
        // WAIT-REASON: an edge whose successor reads none of its predecessor's outputs needs an edge `reason:` (waits already in the baseline are held)
        const waits = diffWaitBaseline(lintWaitReasonsYaml(yaml, resolve(file)), readWaitBaseline(join(defaultGraphsDir(), 'policies/wait-reason-baseline.json'))).added
          .map(w => ({ code: w.code, nodeId: `${w.from} → ${w.to}`, message: w.message }));
        const errors = [...lintFailureReasonsYaml(yaml, reasonPolicy.policy), ...waits];
        const result = { ...shape, errors };
        if (opts.json) await writeStdoutJson(JSON.stringify(result) + '\n');
        else {
          for (const warning of result.warnings) console.log(`${warning.code}${warning.nodeId ? ` (${warning.nodeId})` : ''}: ${warning.message}`);
          for (const error of errors) console.error(`✗ ${error.code} (${error.nodeId}): ${error.message}`);
        }
        if (errors.length) process.exitCode = 1;
      } catch (error) {
        console.error(`graph lint: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  graph.command('obs-categories')
    .description('List declared graph-runner observation categories and allowed events (GRAPH-OBS-CATEGORIES)')
    .option('--json', 'Print the declarative observation category policy as JSON')
    .action(async (opts: { json?: boolean }) => {
      const policy = loadGraphObsCategoriesPolicy();
      if (opts.json) {
        await writeStdoutJson(JSON.stringify(policy) + '\n');
      } else {
        for (const [category, events] of Object.entries(policy.categories)) {
          console.log(`${category}: ${events.join(', ')}`);
        }
      }
    });
  graph.command('kinds')
    .description('Node kind catalog — when to use each kind (LLM · decision · code · check · human · flow · units) · graphs/catalog/node-kinds.yaml (GRAPH-NODE-KIND-CATALOG)')
    .option('--json', 'Print the checked catalog as JSON')
    .option('--brief', 'Print the short form injected into authoring context (graph wizard · Elan planning)')
    .action(async (opts: { json?: boolean; brief?: boolean }) => {
      const { loadNodeKindCatalog, nodeKindBrief, renderNodeKindCatalog } = await import('../graph-kinds/catalog.js');
      const { catalog, errors } = loadNodeKindCatalog();
      if (!catalog) {
        for (const e of errors) console.error(`graph kinds: ${e}`);
        process.exitCode = 1;
        return;
      }
      if (opts.json) await writeStdoutJson(JSON.stringify(catalog) + '\n');
      else if (opts.brief) console.log(nodeKindBrief(catalog));
      else for (const line of renderNodeKindCatalog(catalog)) console.log(line);
    });
  graph.command('policy-check <plugin-dir>')
    .description('Statically validate graph manifests and their declared execution policies before publishing')
    .option('--json', 'Print the validation result as JSON')
    .action((pluginDir: string, opts: { json?: boolean }) => {
      try {
        const loaded = loadGraphPluginFromDir(resolve(pluginDir), { beforePublish: true });
        const graphIds = Object.keys(loaded.graphs).sort();
        emitPluginBundleEvent('loaded', { plugin: loaded.plugin.name, graphCount: graphIds.length });
        emitGraphPublishEvent('validated', { plugin: loaded.plugin.name, graphs: graphIds });
        if (opts.json) {
          process.stdout.write(JSON.stringify({ ok: true, plugin: loaded.plugin.name, graphs: graphIds }) + '\n');
        } else {
          console.log(`graph policy-check: ${loaded.plugin.name} · ${graphIds.length} graph(s) valid`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        emitGraphPublishEvent('rejected', { pluginDir, error: message }, { level: 'warn' });
        console.error(`graph policy-check: ${message}`);
        process.exitCode = 1;
      }
    });
  graph.command('publish <file>')
    .description('Publish a validated graph version to the immutable snapshot store and update the active pointer')
    .option('--version <ver>', 'Override the graph version string recorded in the publish ledger')
    .option('--reason <text>', 'Reason recorded in the publish ledger')
    .option('--actor <id>', 'Actor identity recorded in the publish ledger')
    .option('--json', 'Print the publish receipt as JSON')
    .action(async (file: string, opts: { version?: string; reason?: string; actor?: string; json?: boolean }) => {
      const result = publishGraphVersion({
        graphFile: file,
        version: opts.version,
        reason: opts.reason,
        actor: opts.actor,
        root: runsDeps.root,
      });
      if (opts.json) await writeStdoutJson(`${JSON.stringify(result)}\n`);
      else if (result.ok) console.log(`graph publish: ${result.active.graphId}@${result.active.activeVersion} (${result.active.sha256.slice(0, 12)})`);
      else console.error(`graph publish: ${result.error} — ${result.detail}`);
      if (!result.ok) process.exitCode = 1;
    });
  graph.command('rollback <graph_id>')
    .description('Roll back a published graph to its previous (or specified) SHA-verified snapshot')
    .option('--to <ver>', 'Target published version to restore (defaults to previousVersion)')
    .option('--reason <text>', 'Reason recorded in the rollback ledger')
    .option('--actor <id>', 'Actor identity recorded in the rollback ledger')
    .option('--json', 'Print the rollback receipt as JSON')
    .action(async (graphId: string, opts: { to?: string; reason?: string; actor?: string; json?: boolean }) => {
      // CANVAS-EDIT-DIFF: a canvas-edited graph rolls back through the same gate (lock ⊕ history row ⊕ atomic).
      if (hasCanvasHistory(graphId, { root: runsDeps.root })) {
        const target = opts.to ?? getActiveGraphVersion(graphId, runsDeps.root)?.previousVersion ?? '';
        const canvas = rollbackCanvas(graphId, target, { by: opts.actor?.trim() || 'cli', why: opts.reason?.trim() || 'eln graph rollback' }, { root: runsDeps.root });
        if (opts.json) await writeStdoutJson(`${JSON.stringify(canvas.ok ? { ...canvas, yaml: undefined } : canvas)}\n`);
        else if (canvas.ok) console.log(`graph rollback: ${graphId} -> ${canvas.hash}${canvas.row ? ` (canvas history #${canvas.row.seq})` : ' (already active)'}`);
        else console.error(`graph rollback: ${canvas.error} — ${canvas.detail}`);
        if (!canvas.ok) process.exitCode = 1;
        return;
      }
      const result = rollbackGraphVersion({
        graphId,
        toVersion: opts.to,
        reason: opts.reason,
        actor: opts.actor,
        root: runsDeps.root,
      });
      if (opts.json) await writeStdoutJson(`${JSON.stringify(result)}\n`);
      else if (result.ok) console.log(`graph rollback: ${result.active.graphId} -> ${result.active.activeVersion} (was ${result.entry.previousVersion ?? 'none'})`);
      else console.error(`graph rollback: ${result.error} — ${result.detail}`);
      if (!result.ok) process.exitCode = 1;
    });
  const registerCanvasLogSink = async (): Promise<void> => {
    if (runsDeps.root || runsDeps.wizard) return;
    const { registerStandaloneLogSink } = await import('../domains/standalone-log-sink.js');
    await registerStandaloneLogSink('cli');
  };
  graph.command('apply <file>')
    .hook('preAction', registerCanvasLogSink)
    .description('Apply an edited v2 graph as one canvas edit: v2 diff → checks (schema ⊕ lowering) → new version ⊕ history row')
    .option('--base <file>', 'The v2 YAML the edit started from (defaults to the active published version)')
    .requiredOption('--why <text>', 'Why — recorded in the apply history')
    .option('--by <id>', 'Who — recorded in the apply history', 'cli')
    .option('--json', 'Print the apply result as JSON')
    .action(async (file: string, opts: { base?: string; why: string; by: string; json?: boolean }) => {
      const nextYaml = readFileSync(resolve(file), 'utf8');
      let baseYaml = opts.base ? readFileSync(resolve(opts.base), 'utf8') : undefined;
      if (baseYaml === undefined) {
        const id = (() => { try { const d = parseYaml(nextYaml) as { graph?: { id?: unknown } }; return typeof d?.graph?.id === 'string' ? d.graph.id : ''; } catch { return ''; } })();
        baseYaml = id ? pinActiveGraph(id, { root: runsDeps.root })?.yaml : undefined;
      }
      const result = baseYaml === undefined
        ? { ok: false as const, error: 'no_base', detail: 'graph is not published yet — pass --base <file>' }
        : applyCanvasEdit({ baseYaml, nextYaml, by: opts.by, why: opts.why }, { root: runsDeps.root });
      if (opts.json) await writeStdoutJson(`${JSON.stringify(result)}\n`);
      else if (result.ok) console.log(result.changed ? `graph apply: #${result.row.seq} ${result.row.fromHash} -> ${result.hash} · ${result.row.what}` : `graph apply: no new version (${result.hash} · ${result.reason})`);
      else console.error(`graph apply: ${result.error} — ${'detail' in result ? result.detail : result.issues.map((i) => `${i.check} ${i.path}: ${i.message}`).join('; ')}`);
      if (!result.ok) process.exitCode = 1;
    });
  graph.command('freeze <graph_id> <run_id>')
    .description('WEAVE-FREEZE-APPEND: the run-end strip of a finished run (changes it appended) and its choices — once · discard · freeze (prints the proposal and its digest) · apply (a person, --confirm <digest>)')
    .option('--choice <choice>', 'strip | once | discard | freeze | apply', 'strip')
    .option('--why <text>', 'Why — recorded with a discard tombstone or the apply row')
    .option('--by <id>', 'Who — the person at this terminal', 'cli')
    .option('--confirm <digest>', 'Confirm [적용]: the digest `--choice freeze` printed — refused if the proposal changed since')
    .option('--json', 'Print the result as JSON')
    .action(async (graphId: string, runId: string, opts: { choice: string; why?: string; by: string; confirm?: string; json?: boolean }) => {
      const choice = opts.choice as 'strip' | 'once' | 'discard' | 'freeze' | 'apply';
      if (!['strip', 'once', 'discard', 'freeze', 'apply'].includes(choice)) { console.error(`graph freeze: unknown --choice ${opts.choice}`); process.exitCode = 2; return; }
      const deps = { root: runsDeps.root };
      let confirm: string | undefined;
      if (choice === 'apply') {
        // The person confirms the proposal they READ: its digest from `--choice freeze`. If the ledger or the canon moved
        // since, the door's fold has another digest and the apply is refused — never a text the person did not see.
        if (!opts.confirm) { console.error('graph freeze: [적용] needs --confirm <digest> from `--choice freeze` (a person confirms the proposal)'); process.exitCode = 1; return; }
        const proposed = freezeDoor({ graphId, runId, choice: 'freeze', by: opts.by }, deps);
        if (!proposed.ok || proposed.choice !== 'freeze') { console.error(`graph freeze: ${proposed.ok ? 'no proposal' : `${proposed.error} — ${proposed.detail}`}`); process.exitCode = 1; return; }
        if (proposalDigest(proposed.proposal.nextYaml) !== opts.confirm.trim()) { console.error(`graph freeze: the proposal changed since ${opts.confirm} — read \`--choice freeze\` again`); process.exitCode = 1; return; }
        confirm = proposed.proposal.nextYaml;
      }
      const result = freezeDoor({ graphId, runId, choice, by: opts.by, ...(opts.why ? { why: opts.why } : {}), ...(confirm ? { confirm } : {}) }, deps);
      if (opts.json) await writeStdoutJson(`${JSON.stringify(result)}\n`);
      else if (!result.ok) console.error(`graph freeze: ${result.error} — ${result.detail}`);
      else if (result.choice === 'strip') {
        if (!result.strip) console.log(`graph freeze: run ${runId} changed nothing in ${graphId}`);
        else {
          console.log(`graph freeze: ${result.strip.title} (${graphId}@${result.canonHash} · run ${runId})`);
          for (const c of result.strip.changes) console.log(`  ${c.kind === 'node-added' ? `+ ${c.node} (${c.type})` : `${c.from}${c.outcome ? `:${c.outcome}` : ''} ${c.was || '∅'} -> ${c.to}`} · ${c.by} · ${c.reason}${c.discardedBefore ? ' · discarded before' : ''}`);
          console.log('  choices: --choice once (default) | freeze | discard');
        }
      } else if (result.choice === 'freeze') {
        console.log(`graph freeze: proposal ${result.proposal.applicable ? 'applicable' : 'refused'} · digest ${result.digest}${result.proposal.issues.map((i) => `\n  ${i.check} ${i.path}: ${i.message}`).join('')}`);
        console.log(result.proposal.nextYaml.trimEnd());
        if (result.proposal.applicable) console.log(`  apply with: eln graph freeze ${graphId} ${runId} --choice apply --confirm ${result.digest}`);
      } else if (result.choice === 'apply') console.log(`graph freeze: applied #${result.seq} -> ${result.hash} · ${result.why}`);
      else if (result.choice === 'discard') console.log(`graph freeze: discarded ${result.tombstones} change(s)`);
      else console.log('graph freeze: kept for this run only');
      if (!result.ok) process.exitCode = 1;
    });
  // SPACE-AS-CANVAS-SCOPE E1 — the operator's door to the space lock beside the publication store. This console is the
  // instance owner's (the space admin's); members change graphs through the apply/publish doors, which the lock binds.
  const spaceLockStore = () => join(runsDeps.root ?? effectiveInstanceRoot(), loadGraphPublishPolicy().ledgerSubdir);
  const csv = (value?: string) => (value ?? '').split(',').map((v) => v.trim()).filter(Boolean);
  graph.command('space-lock <action>')
    .description('Space policy lock (admin): show | history | set --hitl a,b [--allow-skills x,y …] | clear — every change is a history row')
    .option('--by <id>', 'Space admin recorded in the lock history')
    .option('--why <text>', 'Why — recorded in the lock history')
    .option('--hitl <ids>', 'Locked HITL node ids (a minimum), comma separated')
    .option('--allow-skills <list>', 'Locked skills allow list (a maximum)')
    .option('--allow-recipes <list>', 'Locked recipes allow list (a maximum)')
    .option('--allow-domain-packs <list>', 'Locked domain packs allow list (a maximum)')
    .option('--json', 'Print the result as JSON')
    .action(async (action: string, opts: { by?: string; why?: string; hitl?: string; allowSkills?: string; allowRecipes?: string; allowDomainPacks?: string; json?: boolean }) => {
      const store = spaceLockStore();
      const out = async (result: Record<string, unknown>, text: string) => {
        if (opts.json) await writeStdoutJson(`${JSON.stringify(result)}\n`);
        else if (result.ok) console.log(text);
        else console.error(`graph space-lock: ${String(result.error)} — ${String(result.detail ?? '')}`);
        if (!result.ok) process.exitCode = 1;
      };
      if (action === 'show') {
        let lock: SpacePolicyLock | undefined;
        try { lock = readSpacePolicyLock(spacePolicyLockPath(store)); }
        catch (error) { await out({ ok: false, error: 'invalid_space_lock', detail: String(error) }, ''); return; }
        await out({ ok: true, lock: lock ?? null }, lock ? `space lock: ${JSON.stringify(lock)}` : 'space lock: none');
        return;
      }
      if (action === 'history') {
        const rows = readSpacePolicyLockHistory(store);
        await out({ ok: true, rows }, rows.length ? rows.map((r) => `${r.at} ${r.action} · ${r.by} · ${r.why}`).join('\n') : 'space lock history: none');
        return;
      }
      if (action !== 'set' && action !== 'clear') { await out({ ok: false, error: 'unknown_action', detail: `${action} (show | history | set | clear)` }, ''); return; }
      if (!opts.by?.trim() || !opts.why?.trim()) { await out({ ok: false, error: 'missing_by_or_why', detail: '--by <admin id> and --why <text> are required to change the lock' }, ''); return; }
      let lock: SpacePolicyLock | null = null;
      if (action === 'set') {
        const allow: Record<string, string[]> = {};
        if (opts.allowSkills !== undefined) allow.skills = csv(opts.allowSkills);
        if (opts.allowRecipes !== undefined) allow.recipes = csv(opts.allowRecipes);
        if (opts.allowDomainPacks !== undefined) allow.domainPacks = csv(opts.allowDomainPacks);
        const hitl = csv(opts.hitl);
        lock = { ...(hitl.length ? { hitl } : {}), ...(Object.keys(allow).length ? { allow } : {}) };
        if (!lock.hitl && !lock.allow) { await out({ ok: false, error: 'empty_lock', detail: 'set needs --hitl or an --allow-* list (use clear to unlock)' }, ''); return; }
      }
      const result = setSpacePolicyLock({ store, actor: { id: opts.by.trim(), role: 'admin' }, lock, why: opts.why.trim() });
      await out(result as unknown as Record<string, unknown>, result.ok ? `space lock: ${result.row.action} by ${result.row.by}` : '');
    });
  graph.command('history <graph_id>')
    .description('Show the canvas apply history (who · what · why · rollback) of a graph')
    .option('--json', 'Print history rows as JSON')
    .action(async (graphId: string, opts: { json?: boolean }) => {
      const rows = readCanvasApplyHistory(graphId, { root: runsDeps.root });
      if (opts.json) { await writeStdoutJson(`${JSON.stringify({ ok: true, rows })}\n`); return; }
      for (const r of rows) console.log(`#${r.seq} ${r.action} ${r.fromHash} -> ${r.toHash} · ${r.by} · ${r.why} · ${r.what} · undo: ${r.rollback.command}`);
      if (!rows.length) console.log(`graph history: no canvas edits (${graphId})`);
    });
  graph.command('active <graph_id>')
    .description('Show the active published version and publish/rollback ledger entries for a graph')
    .option('--json', 'Print active record and ledger as JSON')
    .action(async (graphId: string, opts: { json?: boolean }) => {
      const active = getActiveGraphVersion(graphId, runsDeps.root);
      const ledger = readGraphPublishLedger(runsDeps.root, graphId);
      if (opts.json) await writeStdoutJson(`${JSON.stringify({ ok: Boolean(active), active, ledger })}\n`);
      else if (active) console.log(`graph active: ${active.graphId}@${active.activeVersion} (prev=${active.previousVersion ?? 'none'} · entries=${ledger.length})`);
      else console.error(`graph active: not published (${graphId})`);
      if (!active) process.exitCode = 1;
    });
  graph.command('event <file>')
    .description('Deliver an external event to a graph declaring loop.trigger.events, with durable deduplication')
    .requiredOption('--event-file <path>', 'JSON envelope: eventId, type, dedupeKey, at, payload, and optional sequence')
    .option('--json', 'Print the dispatch disposition and run identity as JSON')
    .action(async (file: string, opts: { eventFile: string; json?: boolean }) => {
      try {
        const source = readFileSync(resolve(opts.eventFile), 'utf8');
        let event: unknown;
        try { event = JSON.parse(source); }
        catch { throw new Error('--event-file must contain a JSON event envelope'); }
        const { dispatchDeclaredGraphExternalEvent } = await import('./graph-events.js');
        const result = await dispatchDeclaredGraphExternalEvent(resolve(file), event, {
          registryRoot: runsDeps.root, stateRoot: runsDeps.root, runRoot: runsDeps.root,
          graphRunOptions: { quiet: true, deps: {
            ...(runsDeps.runBash ? { runBash: runsDeps.runBash } : {}),
            capabilityProviders: runsDeps.capabilityProviders ?? await defaultCapabilityRegistryForGraph(file, runsDeps.root),
          } },
        });
        if (opts.json) await writeStdoutJson(JSON.stringify(result) + '\n');
        else console.log(`${result.graphId}: ${result.disposition}${'runId' in result ? ` · ${result.runId}` : ''}`);
        if ('state' in result && result.state && !['done', 'awaiting-approval'].includes(result.state.status)) process.exitCode = 1;
      } catch (error) {
        console.error(`graph event: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  graph.command('import-n8n <file>')
    .description('Convert a supported n8n Execute Workflow export into graph-v2 YAML')
    .requiredOption('--unit <workflow-id=unit@version>', 'Map the Execute Workflow target id to an installed graph unit')
    .option('--unit-root <path>', 'Directory containing the mapped graph unit (defaults to graphs/units)')
    .requiredOption('--output <path>', 'Write YAML beside the graph-root/units directory so runGraph can resolve the unit')
    .action((file: string, opts: { unit: string; unitRoot?: string; output: string }) => {
      try {
        const splitAt = opts.unit.indexOf('=');
        if (splitAt < 1 || splitAt === opts.unit.length - 1) throw new Error('--unit must be workflow-id=unit@version');
        const workflowId = opts.unit.slice(0, splitAt);
        const call = opts.unit.slice(splitAt + 1);
        const unitRoot = resolve(opts.unitRoot ?? 'graphs/units');
        const resolved = resolveGraphUnit(call, join(unitRoot, 'n8n-import-source.json'));
        const unit = resolved.template.unit;
        if (!unit) throw new Error(`mapped graph is not an opted-in unit: ${call}`);
        // Source: same conservative upper-bound formula used by lowerGraphV2.inferredUnitStepLimit.
        const budget = resolved.template.allowance?.innerSteps ?? resolved.template.nodes.reduce((sum, node) => sum + node.maxVisits *
          (node.kind === 'subgraph' ? (node.budget?.innerSteps ?? 1) : 1), 0);
        // Source: graph-v2 unit-call budgets are positive safe integers.
        if (!Number.isSafeInteger(budget) || budget < 1) throw new Error(`mapped unit has no executable step budget: ${call}`);
        const source = importN8nExecuteWorkflow(readFileSync(resolve(file), 'utf8'), { units: {
          [workflowId]: { call, budget, exits: unit.exits },
        } });
        const output = resolve(opts.output);
        if (basename(output) === 'recipes.yaml') throw new Error('--output cannot replace the graph recipe file');
        if (existsSync(output)) throw new Error('--output already exists; refusing to overwrite an input or graph file');
        if (resolve(realpathSync(dirname(output)), 'units') !== realpathSync(unitRoot))
          throw new Error('--output must be beside the mapped unit directory (<graph-root>/graph.yaml and <graph-root>/units/)');
        writeFileSync(output, source, { flag: 'wx' });
      } catch (error) {
        console.error(`graph import-n8n: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  graph.command('adapt-report')
    .description('Measure recorded graph path diversity, unit calls, adaptations and landings for one goal')
    .requiredOption('--goal <id>', 'Goal ID to measure')
    .option('--from <timestamp>', 'Include runs started at or after this ISO timestamp')
    .option('--to <timestamp>', 'Exclude runs started at or after this ISO timestamp')
    .option('--json', 'Print measurement as JSON')
    .action(async (opts: { goal: string; from?: string; to?: string; json?: boolean }) => {
      try {
        const { queryGraphAdaptReport } = await import('../self-implement/run-ledger.js');
        const report = queryGraphAdaptReport(opts.goal, undefined, { since: opts.from, until: opts.to });
        if (opts.json) await writeStdoutJson(JSON.stringify(report) + '\n');
        else if (report.runCount === 0) console.log(`graph adapt-report: ${opts.goal} · 표본 0 · 제외 ${report.excludedCount} ${JSON.stringify(report.exclusionReasons)} · 미측정 ${report.unmeasuredCount} ${JSON.stringify(report.unmeasuredReasons)}`);
        else {
          const landing = (group: typeof report.adapted) => group.denominator
            ? `${group.landed}/${group.denominator} (${(group.rate! * 100).toFixed(1)}%)` : '표본 0';
          console.log(`graph adapt-report: ${opts.goal} · 경로 ${report.uniquePathSignatures} · 유닛 호출 ${report.unitCallCount} · 적응 ${report.adaptationCount}`);
          console.log(`적응 착지율 ${landing(report.adapted)} · 비적응 착지율 ${landing(report.nonAdapted)}`);
          console.log(`제외 ${report.excludedCount} ${JSON.stringify(report.exclusionReasons)} · 미측정 ${report.unmeasuredCount} ${JSON.stringify(report.unmeasuredReasons)}`);
        }
      } catch (error) {
        console.error(`graph adapt-report: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  graph.command('promote')
    .description('Evaluate an injected ARG promotion fixture; this command never applies or writes an overlay')
    .command('evaluate')
    .requiredOption('--fixture <path>', 'JSON fixture containing trigger, candidate and injected evidence events')
    .option('--json', 'Print the mock-only decision and proposal as JSON')
    .action(async (opts: { fixture: string; json?: boolean }) => {
      try {
        const parsed: unknown = JSON.parse(readFileSync(resolve(opts.fixture), 'utf8'));
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('fixture root must be an object');
        const fixture = parsed as Record<string, unknown>;
        if (typeof fixture.trigger !== 'string' || fixture.candidate === null || typeof fixture.candidate !== 'object'
          || Array.isArray(fixture.candidate) || !Array.isArray(fixture.events)) {
          throw new Error('fixture requires trigger, candidate object and events array');
        }
        const { evaluateArgPromotionFixture } = await import('../self-implement/graph-overlay-yaml.js');
        const result = evaluateArgPromotionFixture(fixture as Parameters<typeof evaluateArgPromotionFixture>[0]);
        if (opts.json) await writeStdoutJson(JSON.stringify(result) + '\n');
        else console.log(`graph promote: ${result.verdict} · mockOnly=${result.mockOnly} · wroteOverlay=false · ${JSON.stringify(result.metrics)}${result.blockers.length ? ` · blockers=${result.blockers.join(',')}` : ''}`);
      } catch (error) {
        console.error(`graph promote evaluate: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  graph.command('wizard-run <request>')
    .description('Run one request through the smart wizard graph and stop at its approval gate')
    .option('--json', 'Print run identity and transitions as JSON')
    .action(async (request: string, opts: { json?: boolean }) => {
      try {
        await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('graph');
        const { runWizardRequest } = await import('../smart-wizard/run.js');
        const result = await runWizardRequest(request);
        const summary = { graphId: result.state.graphId, runId: result.runId, status: result.status,
          path: result.path, transitions: result.transitions };
        if (opts.json) await writeStdoutJson(JSON.stringify(summary) + '\n');
        else console.log(`${summary.graphId} ${summary.runId}: ${summary.status} (${summary.path.join(' → ')})`);
        if (result.status !== 'awaiting-approval' && result.status !== 'done') process.exitCode = 1;
      } catch (error) {
        console.error(`graph wizard-run: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  graph.command('lesson <key>')
    .description('Recall approved receipt or postmortem lessons. Supply --text to propose a new lesson for human approval.')
    .option('--text <lesson>', 'Lesson from the receipt or postmortem')
    .option('--json', 'Print the full graph run')
    .action((key: string, opts: { text?: string; json?: boolean }) => {
      if (!key.trim()) throw new Error('A lesson key is required');
      return runFile(rememberUnit, {
        json: opts.json, input: JSON.stringify({ ask: opts.text, context: { key: key.trim(), recall: true, proposeLesson: opts.text !== undefined } }),
      });
    });

  graph.command('run <file>')
    .option('--dry-run', 'Walk the success path without executing commands')
    .option('--json', 'Print run state as JSON')
    .option('--resume <run_id>', 'Resume a persisted run awaiting approval or restart a failed path with --from')
    .option('--correction <text>', 'Correction text injected on --resume and recorded in corrections.jsonl')
    .option('--from <node_id>', 'Restart a failed run at a node on its saved path (requires --resume)')
    .option('--from-visit <execution_id>', 'Restart a failed run at one exact saved node visit')
    .option('--use-current-graph', 'Use the installed graph rather than the run snapshot')
    .option('--input <json>', 'JSON object passed to the graph run')
    .option('--budget-usd <amount>', 'Run-level USD budget: stop (paused, resumable) before the next node once measured node costUsd reaches it')
    .option('--launch-key <key>', 'Idempotent launch: the same key returns the same run instead of starting another')
    .action((file, opts) => runFile(file, opts));

  async function runFile(file: string, opts: {
    dryRun?: boolean; json?: boolean; resume?: string; correction?: string; from?: string; fromVisit?: string;
    input?: string; useCurrentGraph?: boolean; budgetUsd?: string; launchKey?: string;
  }, interruptedVisit?: string) {
      try {
        await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('graph');
        if (opts.resume && opts.dryRun) throw new Error('--resume cannot be combined with --dry-run');
        if (opts.correction !== undefined && !opts.resume) throw new Error('--correction requires --resume');
        if (opts.from && !opts.resume) throw new Error('--from requires --resume');
        if (opts.fromVisit && !opts.resume) throw new Error('--from-visit requires --resume');
        if (opts.from && opts.fromVisit) throw new Error('--from and --from-visit cannot be combined');
        let input: Record<string, unknown> | undefined;
        if (opts.input !== undefined) {
          let parsed: unknown;
          try { parsed = JSON.parse(opts.input); }
          catch { throw new Error('--input must be a JSON object'); }
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('--input must be a JSON object');
          input = parsed as Record<string, unknown>;
        }
        const root = runsDeps.root ?? effectiveInstanceRoot();
        const resumeRun = opts.resume && !opts.useCurrentGraph && !existsSync(file)
          ? lookupGraphRuns(root, { runId: opts.resume }).runs.find(run => run.graphPath === resolve(file))
          : undefined;
        const snapshotGraphFile = resumeRun?.graphSnapshot && resumeRun.statePath
          ? join(`${resumeRun.statePath}.graph`, 'graph.yaml')
          : undefined;
        const readableGraphFile = snapshotGraphFile && existsSync(snapshotGraphFile) ? snapshotGraphFile : file;
        const graphHeader: unknown = opts.resume ? parseYaml(readFileSync(readableGraphFile, 'utf8')) : undefined;
        const header = graphHeader && typeof graphHeader === 'object' && !Array.isArray(graphHeader)
          ? graphHeader as { graph?: { id?: unknown } } : undefined;
        const appBuildResume = Boolean(opts.resume && header?.graph?.id === 'app-build');
        if (appBuildResume && (opts.input !== undefined || opts.useCurrentGraph))
          throw new Error('app-build resume uses only the saved input and graph snapshot');
        const saved = appBuildResume ? readGraphRun('app-build', opts.resume!, root) : undefined;
        if (interruptedVisit && (!saved || interruptedApprovalVisit(saved, opts.from) !== interruptedVisit)) throw new Error('interrupted approval changed');
        const savedInput = saved?.input && typeof saved.input === 'object' && !Array.isArray(saved.input)
          ? saved.input as Record<string, unknown> : undefined;
        const verifiedOwnerId = opts.dryRun ? undefined : await resolveGraphCliVerifiedOwner(readableGraphFile, savedInput ?? input, runsDeps.ownerDeps);
        const memoryIdentity = !opts.dryRun && verifiedOwnerId && isRememberUnit(file)
          ? rememberIdentity(verifiedOwnerId, runsDeps.root ?? effectiveInstanceRoot()) : undefined;
        if (memoryIdentity && opts.resume && (input || opts.useCurrentGraph))
          throw new Error('Remember resumes only the saved lesson and graph snapshot');
        if (appBuildResume && !verifiedOwnerId) {
          // APP-BUILD-SESSION-REFRESH: name an expired/short session instead of the generic owner refusal.
          const [{ inspectTuiMemberSessionFile, tuiMemberSessionPath }, budget, { getElanousConfigDir }] = await Promise.all([
            import('../tui/member-session-contract.js'), import('../tui/member-session-budget.js'), import('../elanous-config-dir.js')]);
          try {
            budget.assertMemberSessionCovers('approval-start', inspectTuiMemberSessionFile(
              tuiMemberSessionPath(getElanousConfigDir(), process.env.ELANOUS_MEMBER_SESSION_FILE)));
          } catch (error) {
            if (error instanceof budget.MemberSessionExpiringError) throw new Error(error.userMessage);
            throw error;
          }
        }
        if (appBuildResume && (!verifiedOwnerId || verifiedOwnerId !== (savedInput?.context as { memberId?: unknown } | undefined)?.memberId))
          throw new Error('app-build resume requires the fresh saved member and app slot');
        const pendingResume = saved && opts.from === 'publish-approval'
          ? savedAppBuildApprovalResumeInput(saved, file) : undefined;
        if (interruptedVisit && (!pendingResume?.pendingExpiresAt || pendingResume.executionId !== interruptedVisit))
          throw new Error('interrupted approval changed');
        const approvedStart = saved && !opts.from && !opts.fromVisit && saved.status === 'awaiting-approval'
          && saved.pending?.decision === 'approved'
          ? savedAppBuildApprovalStartInput(saved, file) : undefined;
        const formalApproval = pendingResume ?? approvedStart;
        if (formalApproval && !runsDeps.approvalTerminal && (!process.stdin.isTTY || !process.stderr.isTTY))
          throw new Error('formal app-build approval requires an authenticated local terminal');
        // The graph keeps its parent signal after approval; only the approval provider owns its four-minute window.
        const approvalSignal = formalApproval ? new AbortController().signal : undefined;
        const capabilityProviders = runsDeps.capabilityProviders ?? await defaultCapabilityRegistryForGraph(file, runsDeps.root);
        if (formalApproval && !('contracts' in capabilityProviders))
          throw new Error('formal app-build approval needs a declared capability registry');
        const approvalRegistry = formalApproval && approvalSignal && 'contracts' in capabilityProviders
          ? withCliAppBuildApprovalProvider(capabilityProviders, { ownerId: verifiedOwnerId!,
            runId: saved!.runId, appSlug: (pendingResume?.input ?? approvedStart)!.appSlug as string,
            signal: approvalSignal, ...(pendingResume?.pendingExpiresAt ? { resumePendingExpiresAt: pendingResume.pendingExpiresAt } : {}),
            transport: runsDeps.approvalTerminal?.transport,
            presentUrl: runsDeps.approvalTerminal?.presentUrl ?? ((url, expiresAt) => new Promise<void>((done, fail) => {
              process.stderr.write(`Owner approval: ${url}\nExpires: ${expiresAt}\n`, error => {
                if (error) fail(new ApprovalPresentationUnavailableError('owner terminal write failed'));
                else done();
              });
            })) }) : capabilityProviders;
        const budgetUsd = opts.budgetUsd === undefined ? undefined : Number(opts.budgetUsd);
        emitGraphLoopEvent(opts.resume ? 'reentered' : 'loop-started', {
          file,
          dryRun: Boolean(opts.dryRun),
          ...(opts.resume ? { resumeRunId: opts.resume } : {}),
        });
        const childCheckpointFile = process.env[CHILD_CHECKPOINT_ENV];
        // Only this capsule entry owns the checkpoint; nested graph/tool processes must not inherit it.
        delete process.env[CHILD_CHECKPOINT_ENV];
        const state = await runCheckpointedChildGraph(file, { ...(opts.resume ? { resumeRunId: opts.resume } : { dryRun: opts.dryRun }),
          ...(opts.correction !== undefined ? { resumeCorrection: opts.correction } : {}),
          ...(budgetUsd === undefined ? {} : { budgetUsd }), ...(opts.launchKey === undefined ? {} : { launchKey: opts.launchKey }), ...(opts.from && !pendingResume ? { fromNodeId: opts.from } : {}), ...(pendingResume ? { fromVisitId: pendingResume.executionId } : opts.fromVisit ? { fromVisitId: opts.fromVisit } : {}), useCurrentGraph: opts.useCurrentGraph, ...(input === undefined ? {} : { input }),
          ...(verifiedOwnerId ? { verifiedOwnerId } : {}),
          ...(approvalSignal ? { signal: approvalSignal } : {}),
          // A typed command, or a program that types one: counted as a person until that program starts its graph through the runner.
          deps: { ...(runsDeps.root ? { root: runsDeps.root } : {}), startedBy: 'person', capabilityProviders: approvalRegistry,
            ...(memoryIdentity ? { memoryIdentity } : {}),
            callLLM: runsDeps.callLLM ?? (async (prompt: string) => {
              const { buildCliWorkflowDeps } = await import('../cli/workflow.js');
              return buildCliWorkflowDeps().callLLM({ prompt });
            }) } }, childCheckpointFile ? { file: childCheckpointFile, workspace: process.cwd() } : undefined);
        emitGraphLoopEvent('stop', { graphId: state.graphId, runId: state.runId, status: state.status });
        if (opts.json) await writeStdoutJson(JSON.stringify(state) + '\n');
        else console.log(`${state.graphId} ${state.runId}: ${state.status} (${(state.plannedPath ?? state.path).join(' → ')}, executed: ${state.executed})${state.pending ? ` — ${state.pending.message}` : ''}`);
        if (memoryIdentity && !opts.json) {
          const output = [...state.nodes].reverse().map(n => lastJsonObject(n.output)).find(value => value?.result);
          if (output) console.log(JSON.stringify(output.result));
        }
        if (state.status !== 'done' && state.status !== 'awaiting-approval') process.exitCode = 1;
      } catch (error) {
        if (error instanceof GraphProviderInstallError) console.error(JSON.stringify(error.receipt));
        else console.error(`graph run: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
  }

  graph.command('variant <template>')
    .description('Validate and run a graph variant, preserving the resulting graph beside its run ledger')
    .requiredOption('--plan <json>', 'JSON variant plan (maxVisits, routes, or growth)')
    .option('--dry-run', 'Walk the variant without executing commands')
    .option('--run', 'Execute the validated variant')
    .option('--json', 'Print run state as JSON')
    .action(async (file: string, opts: { plan: string; dryRun?: boolean; run?: boolean; json?: boolean }) => {
      try {
        if (opts.dryRun === opts.run) throw new Error('choose exactly one of --dry-run or --run');
        let plan: unknown;
        try { plan = JSON.parse(opts.plan); } catch { throw new Error('--plan must be a JSON object'); }
        if (!plan || typeof plan !== 'object' || Array.isArray(plan) ||
          Object.keys(plan).some(key => !['maxVisits', 'routes', 'growth'].includes(key)) ||
          (plan as Record<string, unknown>).maxVisits !== undefined &&
            (typeof (plan as Record<string, unknown>).maxVisits !== 'object' || (plan as Record<string, unknown>).maxVisits === null || Array.isArray((plan as Record<string, unknown>).maxVisits)) ||
          (plan as Record<string, unknown>).routes !== undefined && (!Array.isArray((plan as Record<string, unknown>).routes) ||
            !(plan as { routes: unknown[] }).routes.every(route => route !== null && typeof route === 'object' && !Array.isArray(route) &&
              typeof (route as Record<string, unknown>).from === 'string' && typeof (route as Record<string, unknown>).to === 'string' &&
              typeof (route as Record<string, unknown>).outcome === 'string')) ||
          (plan as Record<string, unknown>).growth !== undefined &&
            (!(plan as Record<string, unknown>).growth || typeof (plan as Record<string, unknown>).growth !== 'object' ||
              Array.isArray((plan as Record<string, unknown>).growth) ||
              !(plan as { growth: Record<string, unknown> }).growth.node ||
              typeof (plan as { growth: Record<string, unknown> }).growth.from !== 'string' ||
              typeof (plan as { growth: Record<string, unknown> }).growth.outcome !== 'string')) {
          throw new Error('--plan must be a JSON variant plan');
        }
        await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('graph');
        emitGraphDesignEvent('revision-proposed', { file, dryRun: Boolean(opts.dryRun) });
        const state = await runGraph(file, { dryRun: opts.dryRun, variant: { goal: 'g_graph_variant', plan: plan as GraphVariantPlan }, deps: { root: runsDeps.root, startedBy: 'person' } });
        emitGraphDesignEvent('revision-applied', { graphId: state.graphId, runId: state.runId, status: state.status });
        if (opts.json) await writeStdoutJson(JSON.stringify(state) + '\n');
        else console.log(`${state.graphId} ${state.runId}: ${state.status} (${state.path.join(' → ')}, executed: ${state.executed})`);
        if (state.status !== 'done' && state.status !== 'awaiting-approval') process.exitCode = 1;
      } catch (error) {
        console.error(`graph variant: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  graph.command('author <request>')
    .hook('preAction', registerCanvasLogSink)
    .description('Author a validated graph v2 draft without saving it')
    .option('--from <file>', 'Current graph YAML')
    .option('--scope <ids>', 'Comma-separated node IDs')
    .option('--attach <kind=file>', 'Attachment summary', (value: string, previous: string[]) => [...previous, value], [])
    .option('--json', 'Print JSON')
    .action(async (request: string, opts: { from?: string; scope?: string; attach: string[]; json?: boolean }) => {
      try {
        const { authorGraph } = await import('../graph-v2/author/author.js');
        const attachments = opts.attach.map(item => {
          const index = item.indexOf('=');
          const kind = item.slice(0, index);
          if (index < 1 || !['image-summary', 'file-summary', 'n8n-json', 'url-summary'].includes(kind)) throw new Error('invalid --attach kind=file');
          return { kind: kind as 'image-summary' | 'file-summary' | 'n8n-json' | 'url-summary', text: readFileSync(resolve(item.slice(index + 1)), 'utf8') };
        });
        const result = await authorGraph({ request, ...(opts.from ? { currentYaml: readFileSync(resolve(opts.from), 'utf8') } : {}),
          ...(opts.scope !== undefined ? { scope: { nodeIds: opts.scope.split(',').filter(Boolean) } } : {}), attachments }, runsDeps.wizard);
        if (opts.json) await writeStdoutJson(JSON.stringify(result) + '\n');
        else process.stdout.write(result.draftYaml + (result.applicable ? '' : `\n# ${result.reasons.join('; ')}\n`));
        if (!result.applicable) process.exitCode = 1;
      } catch (error) { console.error(`graph author: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
    });
  graph.command('wizard <prompt>')
    .description('말 한 줄로 그래프 YAML 을 짓고 같은 검증기 ⊕ graph run --dry-run 으로 확인한다(저장하지 않는다) — --from 이면 그 그래프를 고친다')
    .option('--kind <kind>', 'harness | workflow', 'harness')
    .option('--from <file>', '고칠 그래프 YAML (편집 경로)')
    .option('--out <file>', 'YAML 을 이 파일에 쓰고, 하니스면 같은 폴더에 recipes.yaml 도 쓴다(있으면 덮지 않는다)')
    .option('--json', '결과를 JSON 으로')
    .option('--run', '생성된 그래프의 dry-run 경로를 보여 준다(--dry-run 과 함께만)')
    .option('--dry-run', '--run 과 함께: 명령을 실행하지 않고 경로만 걷는다')
    .action(async (prompt: string, opts: { kind: string; from?: string; out?: string; json?: boolean; run?: boolean; dryRun?: boolean }) => {
      try {
        if (opts.kind !== 'harness' && opts.kind !== 'workflow') throw new Error('--kind must be harness or workflow');
        if (opts.run && !opts.dryRun) throw new Error('--run is only supported with --dry-run (run the saved graph with `elanous graph run <file>`)');
        if (opts.run && opts.kind !== 'harness') throw new Error('--run --dry-run walks harness graphs only');
        await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('graph');
        const { authorGraph } = await import('../graph-v2/author/author.js');
        const currentYaml = opts.from ? readFileSync(opts.from, 'utf8') : undefined;
        const started = Date.now();
        const result = await authorGraph({ legacyWizard: true, prompt, kind: opts.kind, ...(currentYaml ? { currentYaml } : {}) }, runsDeps.wizard);
        const ms = Date.now() - started;
        let recipesNote: string | undefined;
        if (opts.out) {
          const { writeFileSync } = await import('node:fs');
          const { dirname } = await import('node:path');
          writeFileSync(opts.out, result.yaml);
          if (result.recipes) {
            const recipesPath = join(dirname(resolve(opts.out)), 'recipes.yaml');
            if (existsSync(recipesPath) && readFileSync(recipesPath, 'utf8') !== result.recipes) recipesNote = `recipes.yaml 이 이미 있어 덮지 않았다: ${recipesPath}`;
            else { writeFileSync(recipesPath, result.recipes); recipesNote = `recipes ${recipesPath}`; }
          }
        }
        if (opts.json) {
          await writeStdoutJson(JSON.stringify({ ...result, ms, ...(recipesNote ? { recipesNote } : {}) }) + '\n');
        } else {
          if (!opts.out) process.stdout.write(result.yaml);
          console.log(`# ${result.ok ? 'ok' : 'invalid'} · id ${result.id} · base ${result.base ?? '-'} · attempts ${result.attempts} · ${(ms / 1000).toFixed(1)}s${opts.out ? ` · saved ${opts.out}` : ''}`);
          console.log(`# ${result.summary}`);
          if (recipesNote) console.log(`# ${recipesNote}`);
          for (const issue of result.issues) console.log(`# issue: ${issue}`);
          if (result.dryRun && (opts.run || !result.ok)) console.log(`# dry-run ${result.dryRun.status}: ${result.dryRun.path.join(' → ')}`);
        }
        if (!result.ok) process.exitCode = 1;
      } catch (error) {
        console.error(`graph wizard: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  graph.command('step <step>')
    .description('그래프 마법사 단계 하나를 실행한다(graph run 의 cmd 노드가 부른다 · 마지막 줄 JSON {outcome})')
    .option('--arg <text>', '단계 인자')
    .option('--retries <n>', '실패하면 이 횟수만큼 다시 시도', '0')
    .action(async (step: string, opts: { arg?: string; retries: string }) => {
      const { runWizardStepWithRetries } = await import('../graph-wizard/steps.js');
      const result = runWizardStepWithRetries(step, opts.arg, Number.parseInt(opts.retries, 10) || 0);
      if (result.error) console.error(result.error);
      console.log(JSON.stringify({ outcome: result.outcome, tries: result.tries, ...(result.text ? { text: result.text.slice(0, 20_000) } : {}), ...(result.error ? { error: result.error } : {}) }));
      if (result.outcome === 'fail') process.exitCode = 1;
    });
  graph.command('tick <file>')
    .description('Advance one graph run, resuming a pending decision or starting only when requested')
    .option('--start', 'Start a new run when the graph is idle')
    .option('--schedule', 'Subscribe graph YAML triggers.schedule to the workflow scheduler and tick on each fire')
    .option('--webhook', 'Subscribe graph YAML triggers.webhook to the workflow webhook router and tick on each request')
    .option('--port <n>', 'Port for --webhook to listen on (default: any free port)')
    .option('--input <json>', 'JSON object passed to a newly started run')
    .option('--json', 'Print the tick result as JSON')
    .action(async (file: string, opts: { start?: boolean; schedule?: boolean; webhook?: boolean; port?: string; input?: string; json?: boolean }) => {
      try {
        if (opts.schedule && (opts.start || opts.input !== undefined || opts.json)) throw new Error('--schedule cannot be combined with --start, --input or --json');
        if (opts.webhook && (opts.schedule || opts.start || opts.input !== undefined || opts.json)) throw new Error('--webhook cannot be combined with --schedule, --start, --input or --json');
        if (opts.port !== undefined && !opts.webhook) throw new Error('--port requires --webhook');
        if (opts.port !== undefined && (!/^\d+$/.test(opts.port) || Number(opts.port) > 65535)) throw new Error('--port must be an integer from 0 to 65535');
        if (opts.input !== undefined && !opts.start) throw new Error('--input requires --start');
        let input: Record<string, unknown> | undefined;
        if (opts.input !== undefined) {
          let parsed: unknown;
          try { parsed = JSON.parse(opts.input); }
          catch { throw new Error('--input must be a JSON object'); }
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('--input must be a JSON object');
          input = parsed as Record<string, unknown>;
        }
        await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('graph');
        const { graphTick } = await import('./graph-tick.js');
        if (opts.webhook) {
          const { createWebhookSource } = await import('../workflow-runtime/triggers/webhook-source.js');
          const graphFile = resolve(file);
          const source = createWebhookSource();
          // The CLI tick callback is the graph counterpart of the workflow webhook router's onEmit.
          source.subscribeGraph(graphFile, async () => {
            try {
              const { tellAboutGraph } = await import('./graph-notify.js');
              const result = await graphTick(graphFile, { startIfIdle: true, deps: { notify: async () => { await tellAboutGraph(graphFile); } } });
              if (result.status === 'refused') return { ok: false, error: `refused: ${result.reason}` };
              if (result.status === 'failed') return { ok: false, runId: result.runId, error: 'failed' };
              return result.runId ? { ok: true, runId: result.runId } : { ok: false, error: `no run (${result.action})` };
            } catch (error) {
              debug.log('graph.runner', 'webhook-tick-failed', { file: graphFile, error: error instanceof Error ? error.message : String(error) });
              return { ok: false, error: error instanceof Error ? error.message : String(error) };
            }
          // This listener has no gate in front of it (the Nexus route asks for the owner's key first). Any program
          // on this computer, and any web page open on it, can post here: without auth the door stays closed.
          }, { authRequired: true });
          if (!source.subscriptions().length) throw new Error('graph triggers.webhook is missing');
          await source.start();
          const server = Bun.serve({
            hostname: '127.0.0.1',
            port: opts.port === undefined ? 0 : Number(opts.port),
            fetch: async (request) => {
              const response = await source.dispatch({
                method: request.method, path: new URL(request.url).pathname,
                headers: Object.fromEntries(request.headers), body: await request.text(),
              });
              return response ? new Response(response.body, { status: response.status, headers: response.headers }) : new Response('webhook source not started', { status: 503 });
            },
          });
          console.log(`graph webhook: ${source.subscriptions().length} active on http://127.0.0.1:${server.port}`);
          const shutdown = () => { void server.stop(true).then(() => source.stop()).then(() => { process.exitCode = 0; }); };
          process.once('SIGINT', shutdown);
          process.once('SIGTERM', shutdown);
          return;
        }
        if (opts.schedule) {
          const { createScheduleSource } = await import('../workflow-runtime/triggers/schedule-source.js');
          const graphFile = resolve(file);
          const source = createScheduleSource();
          const graphDocument = readGraphFile(graphFile) as { graph_id?: string; loop?: { trigger?: { events?: string[] } } };
          const cutEventSubscribed = graphDocument.graph_id === 'release-loop'
            && graphDocument.loop?.trigger?.events?.includes('release.cut.due') === true;
          // The CLI tick callback is the graph counterpart of the workflow scheduler's onEmit.
          const onScheduledTick = async (fire: { nodeId: string; scheduledAt: number }) => {
            try {
              const { tellAboutGraph } = await import('./graph-notify.js');
              if (cutEventSubscribed) {
                const { emitDueReleaseCutEvents } = await import('../release-loop/release-schedule.js');
                const { runUnattendedRelease } = await import('../../scripts/release-loop/unattended-release.js');
                try {
                  await emitDueReleaseCutEvents(new Date().toISOString(), async event => {
                    const fired = await runUnattendedRelease({ version: event.version, triggerEvent: event });
                    await tellAboutGraph(graphFile);
                    if (fired.state?.status === 'failed') console.error(`graph tick: ${fired.state.runId}: failed`);
                  });
                } catch (error) {
                  debug.log('graph.runner', 'cut-event-failed', { file: graphFile, error: error instanceof Error ? error.message : String(error) });
                  console.error(`graph cut event: ${error instanceof Error ? error.message : String(error)}`);
                }
                const resumed = await graphTick(graphFile, { deps: { notify: async () => { await tellAboutGraph(graphFile); } } });
                if (resumed.status === 'refused') console.error(`graph tick: refused: ${resumed.reason}`);
                else if (resumed.status === 'failed') console.error(`graph tick: ${resumed.runId}: failed`);
                return;
              }
              const result = await runScheduledGraphTick(graphFile, fire, { notify: async () => { await tellAboutGraph(graphFile); } });
              if (result.status === 'refused') console.error(`graph tick: refused: ${result.reason}`);
              else if (result.status === 'failed') console.error(`graph tick: ${result.runId}: failed`);
            } catch (error) {
              debug.log('graph.runner', 'schedule-tick-failed', { file: graphFile, error: error instanceof Error ? error.message : String(error) });
              console.error(`graph tick: ${error instanceof Error ? error.message : String(error)}`);
            }
          };
          source.subscribeGraph(graphFile, onScheduledTick);
          if (!source.subscriptions().length) throw new Error('graph triggers.schedule is missing');
          await source.start();
          if (source.handle()?.skipped.length) {
            const reasons = source.handle()!.skipped.map(item => item.reason).join('; ');
            await source.stop();
            throw new Error(`graph schedule skipped: ${reasons}`);
          }
          console.log(`graph schedule: ${source.subscriptions().length} active`);
          const shutdown = () => { void source.stop().then(() => { process.exitCode = 0; }); };
          process.once('SIGINT', shutdown);
          process.once('SIGTERM', shutdown);
          return;
        }
        const result = await graphTick(file, { startIfIdle: opts.start, ...(input === undefined ? {} : { input }),
          deps: { notify: async () => { const { tellAboutGraph } = await import('./graph-notify.js'); await tellAboutGraph(resolve(file)); } } });
        if (opts.json) await writeStdoutJson(JSON.stringify(result) + '\n');
        else console.log(`graph tick: ${result.action}${result.runId ? ` ${result.runId}: ${result.status}` : ''}`);
        if (result.status === 'failed' || result.status === 'refused') process.exitCode = 1;
      } catch (error) {
        console.error(`graph tick: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  graph.command('notify')
    .description('Deliver graph run events not yet recorded in the notification ledger')
    .option('--dry-run', 'Preview notifications without sending or recording them')
    .option('--graphs-dir <path>', 'Read graph declarations from this directory')
    .action(async (opts: { dryRun?: boolean; graphsDir?: string }) => {
      try {
        if (!opts.dryRun) await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('graph');
        const { notifyGraphEvents } = await import('./graph-notify.js');
        const events = await notifyGraphEvents({ dryRun: opts.dryRun, ...(opts.graphsDir ? { graphsDir: opts.graphsDir } : {}) });
        if (opts.dryRun) for (const event of events) console.log(`${event.id} ${event.message}`);
        console.log(`${opts.dryRun ? 'pending' : 'sent'} graph notifications: ${events.length}`);
      } catch (error) {
        console.error(`graph notify: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  graph.command('approve <graph_id> <run_id>')
    .option('--reject', 'Reject instead of approving')
    .option('--outcome <name>', 'Choose a declared named approval outcome (release gate waiver only)')
    .option('--choice <key>', 'Choose one declared HITL option key (nodes with 3+ options); the default option records a rejection')
    .option('--by <name>', 'Record the approver name')
    .action(async (graphId: string, runId: string, opts: { reject?: boolean; outcome?: string; choice?: string; by?: string }) => {
      try {
        if (opts.choice !== undefined && opts.reject) throw new Error('--choice cannot be combined with --reject (the chosen option decides)');
        // A release approval is the decision point for a live publish run. Resume its
        // saved graph immediately so approval does not depend on a later manual tick.
        // Resolve the release graph before recording the irreversible decision; if it
        // is unavailable, leave the approval undecided so an operator can retry.
        const releaseGraph = graphId === 'release-loop' ? findGraphFile(graphId, runsDeps.graphRoots) : undefined;
        if (graphId === 'release-loop' && !releaseGraph) throw new Error('release-loop graph file not found; approval was not recorded');
        if (opts.outcome === 'waived-known-issue') {
          if (!releaseGraph) throw new Error('known-issue waiver requires the release-loop graph');
          const installed = readGraphFile(releaseGraph) as { edges?: Array<{ from?: string; map?: Record<string, string> }> };
          if (installed.edges?.find((edge) => edge.from === KNOWN_ISSUE_ROUTE.approval)?.map?.[KNOWN_ISSUE_ROUTE.outcome] !== KNOWN_ISSUE_ROUTE.passed)
            throw new Error('installed release graph lacks the known-issue waiver edge');
        }
        const chosen = opts.choice === undefined ? undefined
          : readGraphRun(graphId, runId, runsDeps.root ?? effectiveInstanceRoot()).pending?.choices?.find(option => option.key === opts.choice);
        // An undeclared key falls through as 'approved' so decideGraphApproval refuses it with its own event.
        const decision = opts.reject || chosen?.default === true ? 'rejected' : 'approved';
        let approver = opts.by;
        const root = runsDeps.root ?? effectiveInstanceRoot();
        const saved = readGraphRun(graphId, runId, root);
        if (saved.memoryIdentity || (saved.pending?.memoryItemId && saved.graphPath && isRememberUnit(saved.graphPath))) {
          const owner = await resolveGraphCliVerifiedOwner(rememberUnit, undefined, runsDeps.ownerDeps);
          const identity = rememberIdentity(owner, root);
          if (identity.memberId !== saved.memoryIdentity?.memberId || identity.universe !== saved.memoryIdentity.universe)
            throw new Error('Only the verified lesson owner can decide this approval');
          approver = identity.memberId;
        }
        const state = decideGraphApproval(graphId, runId, decision, approver, runsDeps.root,
          opts.outcome === undefined ? undefined : { nodeId: KNOWN_ISSUE_ROUTE.approval, visit: 1, outcome: opts.outcome }, opts.choice);
        if (releaseGraph) {
          await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('graph');
          const { graphTick } = await import('./graph-tick.js');
          const result = await graphTick(releaseGraph, { resumeRunId: runId, deps: { root: runsDeps.root, runBash: runsDeps.runBash } });
          console.log(`${state.graphId} ${state.runId}: ${state.pending?.decision}${state.pending?.choice === undefined ? '' : ` (${state.pending.choice})`} · ${result.action} ${result.status ?? ''}`.trim());
        } else {
          console.log(`${state.graphId} ${state.runId}: ${state.pending?.decision}${state.pending?.choice === undefined ? '' : ` (${state.pending.choice})`}`);
          // A live launcher owns continuation. For an exited launcher use the same
          // snapshot, owner checks and providers as an explicit run --resume.
          // In-process callers can identify themselves even when ps is unavailable.
          const startMs = runsDeps.processStartMs ?? ((pid: number) =>
            psProcessStartMs(pid) ?? (pid === process.pid ? performance.timeOrigin : null));
          if (decision === 'approved' && graphRunAlive(state, startMs) === false) {
            if (!state.graphPath) throw new Error('approval recorded but the original graph path is missing');
            await runFile(state.graphPath, { resume: state.runId });
          }
        }
        if (opts.reject) {
          console.error(`${state.graphId} ${state.runId}: approval rejected${opts.by ? ` by ${opts.by}` : ''}`);
          process.exitCode = 1;
        }
      } catch (error) {
        console.error(`graph approve: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  const runs = graph.command('runs').description('List and inspect persisted graph runs');
  // Keep the run-ledger route compatible while exposing the first-class dashboard.
  for (const parent of [graph, runs]) parent.command('verb-matrix')
    .description('Count completed verb runs by body, hand runtime and observed brain')
    .option('--json', 'Print all cells and receipt diagnostics as JSON')
    .option('--m1', 'Fold hand runtimes into the M1 view: 7 verbs × hand tab and child harness, with missing cells')
    .option('--by-body', 'Show the 7 verbs × 5 bodies view')
    .action(async (opts: { json?: boolean; m1?: boolean; byBody?: boolean }, command: Command) => {
      const { verbBodyMatrix, renderVerbBodyMatrix, m1VerbBodyView, renderM1VerbBodyView } = await import('./verb-body-matrix.js');
      const { readPublishedVerbMatrixSummary, readVerbMatrixSummary } = await import('./verb-body-matrix-summary.js');
      const root = runsDeps.root ?? effectiveInstanceRoot();
      const hasLedger = existsSync(join(root, 'graph-runs'));
      const summary = parent === runs ? undefined : readPublishedVerbMatrixSummary(root);
      if (parent !== runs && !summary && !hasLedger) {
        readVerbMatrixSummary(root);
        command.configureOutput().writeOut!((opts.json ? JSON.stringify({ status: 'pending', generatedAt: null }) : 'Verb matrix summary is not available yet; refresh started.') + '\n');
        process.exitCode = 1;
        return;
      }
      const matrix = summary ? (!!opts.byBody && !opts.m1 ? summary.byBody : summary.standard)
        : verbBodyMatrix(root, !!opts.byBody && !opts.m1);
      if (parent !== runs) readVerbMatrixSummary(root);
      const view = opts.m1 ? m1VerbBodyView(matrix) : null;
      const text = view ? (opts.json ? JSON.stringify(view) : renderM1VerbBodyView(view))
        : opts.json ? JSON.stringify(matrix) : renderVerbBodyMatrix(matrix);
      command.configureOutput().writeOut!(text + '\n');
      if (view && !view.complete) process.exitCode = 1;
    });
  const alive = (state: Pick<GraphRunState, 'pid' | 'pidStartedAt'>) => graphRunAlive(state, runsDeps.processStartMs);
  const row = (state: Pick<GraphRunState, 'runId' | 'graphId' | 'status' | 'path' | 'startedAt' | 'finishedAt' | 'pid' | 'pidStartedAt'>) => ({
    runId: state.runId, graphId: state.graphId, status: state.status,
    lastNode: state.path.at(-1) ?? null, startedAt: state.startedAt ?? null,
    finishedAt: state.finishedAt ?? null, alive: alive(state),
  });
  const warning = (unreadable: number) => { if (unreadable) console.error(`⚠ 못 읽은 원장 ${unreadable}`); };
  runs.command('watch <run_id>')
    .description('Replay and optionally follow durable events for one graph run')
    .option('--type <type>', 'Only show this event type')
    .option('--follow', 'Keep watching until the run completes or interrupted')
    .option('--json', 'Print one JSON event per line')
    .action(async (runId: string, opts: { type?: string; follow?: boolean; json?: boolean }) => {
      const controller = new AbortController();
      const interrupt = () => controller.abort();
      if (opts.follow) process.once('SIGINT', interrupt);
      try {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId) || runId === '.' || runId === '..') throw new Error(`invalid run id: ${runId}`);
        const { runs: matches } = lookupGraphRuns(runsDeps.root, { runId, prefix: true });
        if (matches.length !== 1) throw new Error(matches.length ? `ambiguous run id: ${runId}` : `no run: ${runId}`);
        const saved = matches[0]!;
        for await (const event of watchGraphRunEvents(runsDeps.root ?? effectiveInstanceRoot(), saved.graphId, saved.runId,
          { type: opts.type, follow: opts.follow, signal: controller.signal })) {
          if (opts.json) await writeStdoutJson(JSON.stringify(event) + '\n');
          else console.log(`${event.sequence} · ${event.emittedAt} · ${event.type} · ${event.source.nodeId ?? 'runner'} · ${event.eventId}`);
        }
      } catch (error) {
        console.error(`graph runs watch: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      } finally {
        if (opts.follow) process.removeListener('SIGINT', interrupt);
      }
    });
  runs.command('subscribe <run_id>')
    .description('Send matching run events to one seat via eln msg')
    .requiredOption('--to <seat>', 'Subscriber seat address')
    .option('--type <type>', 'Event type (defaults to failed node-end)')
    .option('--node <node_id>', 'Filter by source node')
    .option('--outcome <outcome>', 'Filter by outcome')
    .action((runId: string, opts: { to: string; type?: string; node?: string; outcome?: string }) => {
      try {
        const { runs: matches } = lookupGraphRuns(runsDeps.root, { runId });
        if (matches.length !== 1) throw new Error(matches.length ? `ambiguous run id: ${runId}` : `no run: ${runId}`);
        const saved = matches[0]!;
        const match = { ...(opts.node ? { nodeId: opts.node } : {}),
          ...(opts.outcome ? { outcome: opts.outcome } : !opts.type ? { outcome: 'fail' } : {}) };
        saveGraphRunMsgSubscriber(runsDeps.root ?? effectiveInstanceRoot(), saved.graphId, saved.runId,
          { to: opts.to, type: opts.type ?? 'node-end', ...(Object.keys(match).length ? { match } : {}) });
        console.log(`${saved.graphId}/${saved.runId}: ${opts.to} subscribed to ${opts.type ?? 'node-end'}`);
      } catch (error) {
        console.error(`graph runs subscribe: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  runs.command('hands')
    .description('Per axis of the operating north star: how many runs ended well with no person (north-star-axes.yaml)')
    .option('--hours <N>', 'Runs started in the last N hours', '24')
    .option('--json', 'Print the rows as JSON')
    .action(async (opts: { hours: string; json?: boolean }) => {
      try {
        if (!/^[1-9]\d*$/.test(opts.hours)) throw new Error('--hours must be a positive integer');
        const { axisLine, axisRows, loadAxes, runsOf } = await import('./hand-mark.js'), axes = loadAxes(), since = Date.now() - Number(opts.hours) * 3_600_000;
        const { runs: all, unreadable } = runsOf(runsDeps.root ?? effectiveInstanceRoot(), axes, since), rows = axisRows(all, axes, since);
        if (opts.json) await writeStdoutJson(JSON.stringify(rows) + '\n');
        else for (const r of rows) { console.log(axisLine(r)); for (const c of r.causes.slice(0, 3)) console.log(`    ${c.n} × ${c.why}`); }
        warning(unreadable);
      } catch (error) {
        console.error(`graph runs hands: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  runs.command('list')
    .option('--graph <id>', 'Filter by graph id')
    .option('--state <status>', 'Filter by run status')
    .option('--limit <N>', 'Maximum number of runs')
    .option('--json', 'Print runs as JSON')
    .action(async (opts: { graph?: string; state?: string; limit?: string; json?: boolean }) => {
      try {
        if (opts.limit !== undefined && (!/^[1-9]\d*$/.test(opts.limit) || !Number.isSafeInteger(Number(opts.limit)))) throw new Error('--limit must be a positive integer');
        const { runs: all, unreadable } = listGraphRunRows(runsDeps.root, opts.graph);
        const selected = all.filter((state) => (!opts.graph || state.graphId === opts.graph) && (!opts.state || state.status === opts.state))
          .slice(0, opts.limit === undefined ? undefined : Number(opts.limit)).map(row);
        debug.log('graph.runs', 'list', { count: selected.length, unreadable, alive: selected.filter((state) => state.alive === true).length });
        if (opts.json) await writeStdoutJson(JSON.stringify(selected) + '\n');
        else for (const state of selected) console.log(`${state.runId} · ${state.graphId} · ${state.status} · ${state.lastNode ?? '-'} · ${state.startedAt ?? '-'} · ${state.finishedAt ?? '-'} · alive=${state.alive}`);
        warning(unreadable);
      } catch (error) {
        console.error(`graph runs list: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  for (const action of ['stop', 'destroy'] as const) {
    runs.command(`${action} <run_id>`)
      .description(action === 'stop' ? 'Fail a running or orphaned run so it can be resumed' : 'Stop and delete a run and its owned artifacts')
      .action(async (runId: string) => {
        try {
          // Without the sink the stop/destroy observation lines never reach the log store (only `graph run` had it).
          await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('graph');
          if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId) || runId === '.' || runId === '..') throw new Error(`invalid run id: ${runId}`);
          const { runs: matches, unreadable } = lookupGraphRuns(runsDeps.root, { runId, prefix: true });
          if (matches.length !== 1) throw new Error(matches.length ? `ambiguous run id: ${runId}\n${matches.map(state => `${state.graphId}/${state.runId}`).join('\n')}` : `no run: ${runId}`);
          const saved = matches[0]!;
          // Stopping a live release root skips the graph's traffic-failed-restore node.
          // Refuse before signalling or changing the ledger; auxiliary fan-out runs are distinct.
          // A freshly started fan-out child may not have persisted its path yet.
          const first = saved.path[0] ?? saved.entryNodeId ?? saved.currentNode?.nodeId;
          const releaseRoot = saved.graphId === 'release-loop' && !saved.parentRunId
            && (!first || first === 'traffic-prep' || first === 'cut-branch' || first === 'version-release');
          if (saved.status === 'running' && releaseRoot)
            throw new Error(`release run ${action} refused: stopping bypasses traffic-failed-restore; use the coordinated release recovery path`);
          const state = manageGraphRun(saved.graphId, saved.runId, action, runsDeps.root, runsDeps.processStartMs, undefined, undefined, 'person');
          if (action === 'stop' && saved.graphId === 'release-loop' && saved.input && typeof saved.input === 'object') {
            const version = (saved.input as Record<string, unknown>).version;
            if (typeof version === 'string') {
              const { gateShardsPath, markGateShardsStopRequested } = await import('../release-loop/gate-shards.js');
              const path = gateShardsPath(version, runsDeps.root);
              const requested = markGateShardsStopRequested(path, saved.runId);
              if (requested) {
                const { appendGateShardLifecycleState, gateShardLedgerPath } = await import('../release-loop/gate-shard-ledger.js');
                const ids = requested.shards.filter((shard) => shard.state === 'stop-requested').map((shard) => shard.id);
                const attemptIds = new Map(requested.shards.flatMap((shard) => shard.attemptId ? [[shard.id, shard.attemptId] as const] : []));
                const ledgerErrors = appendGateShardLifecycleState(gateShardLedgerPath(version, runsDeps.root), ids, 'stop-requested', new Date().toISOString(), null, attemptIds);
                debug.log('graph.runs', 'shard-stop-requested', { graphId: saved.graphId, runId: saved.runId, version,
                  shards: ids.length, terminalConfirmed: false, ledgerErrors });
              } else debug.log('graph.runs', 'shard-stop-unmeasured', { graphId: saved.graphId, runId: saved.runId, version }, { level: 'warn' });
            }
          }
          console.log(`${state.graphId} ${state.runId}: ${action === 'stop' ? state.status : 'destroyed'}`);
          warning(unreadable);
        } catch (error) {
          console.error(`graph runs ${action}: ${error instanceof Error ? error.message : String(error)}`);
          process.exitCode = 1;
        }
      });
  }
  runs.command('resume <run_id>')
    .option('--from <node_id>', 'Restart at this node on the saved path')
    .option('--from-visit <execution_id>', 'Restart at one exact saved node visit')
    .option('--use-current-graph', 'Use the installed graph and enforce the original hash')
    .option('--file <path>', 'Graph file for a legacy run without a recorded graph path')
    .option('--json', 'Print run state as JSON')
    .action(async (runId: string, opts: { from?: string; fromVisit?: string; useCurrentGraph?: boolean; file?: string; json?: boolean }) => {
      try {
        await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('graph');
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId) || runId === '.' || runId === '..') throw new Error(`invalid run id: ${runId}`);
        const { runs: matches, unreadable } = lookupGraphRuns(runsDeps.root, { runId, prefix: true });
        if (matches.length !== 1) {
          if (matches.length) console.error(`ambiguous run id: ${runId}\n${matches.map((state) => `${state.graphId}/${state.runId}`).join('\n')}`);
          else console.error(`no run: ${runId}`);
          warning(unreadable);
          process.exitCode = 1;
          return;
        }
        const saved = matches[0]!;
        if (opts.from && opts.fromVisit) throw new Error('--from and --from-visit cannot be combined');
        if (saved.graphSnapshot && opts.file && (!saved.graphPath || resolve(opts.file) !== resolve(saved.graphPath))) {
          throw new Error('--file cannot change the graph path of a snapshot run (이 런은 시작 때 그래프 사본이 있다 — --file 대신 --use-current-graph)');
        }
        const from = opts.fromVisit ? undefined : opts.from ?? (saved.status === 'failed' ? [...saved.nodes].reverse().find((node) => !node.ok)?.nodeId : undefined);
        // A cancelled TUI presentation can only poll its original pending approval. Re-enter the
        // authenticated CLI path, including its fresh member/slot, terminal and snapshot checks.
        const interrupted = interruptedApprovalVisit(saved, from);
        if (interrupted && saved.graphPath && !opts.useCurrentGraph
          && (runsDeps.approvalTerminal || (process.stdin.isTTY && process.stderr.isTTY)))
          return runFile(saved.graphPath, { resume: saved.runId, from, json: opts.json }, interrupted);
        // Other generic restarts have no owner window.
        const trustedOnly = genericResumeApprovalRefusal(saved, opts.fromVisit
          ? saved.nodes.find(node => node.executionId === opts.fromVisit)?.nodeId : from);
        if (trustedOnly) throw new Error(trustedOnly);
        const file = saved.graphSnapshot
          ? saved.graphPath
          : opts.file ?? (saved.graphPath && existsSync(saved.graphPath) ? saved.graphPath : undefined) ?? findGraphFile(saved.graphId);
        if (!file) throw new Error(`graph file not found for ${saved.graphId}/${saved.runId}; provide --file`);
        // Reverify the lesson owner after an interrupted or failed auto-resume.
        if (saved.memoryIdentity && saved.graphPath && isRememberUnit(saved.graphPath))
          return runFile(saved.graphPath, { ...opts, resume: saved.runId, from });
        const state = await runGraph(file, { resumeRunId: saved.runId, resumeGraphId: saved.graphId, fromNodeId: from,
          ...(opts.fromVisit ? { fromVisitId: opts.fromVisit } : {}),
          useCurrentGraph: opts.useCurrentGraph, deps: { root: runsDeps.root, startedBy: 'person' } });
        if (opts.json) await writeStdoutJson(JSON.stringify(state) + '\n');
        else console.log(`${state.graphId} ${state.runId}: ${state.status} (${state.path.join(' → ')}, executed: ${state.executed})`);
        if (!opts.json && state.status === 'failed') {
          const approvalError = state.nodes.find(node => node.ok === false
            && requiresTrustedApprovalResume(node.error))?.error;
          if (approvalError) console.error(approvalError);
        }
        if (state.status !== 'done' && state.status !== 'awaiting-approval') process.exitCode = 1;
        warning(unreadable);
      } catch (error) {
        console.error(`graph runs resume: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  runs.command('status <run_id>')
    .option('--json', 'Print run detail as JSON')
    .action(async (runId: string, opts: { json?: boolean }) => {
      try {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId) || runId === '.' || runId === '..') throw new Error(`invalid run id: ${runId}`);
        const { runs: matches, unreadable } = lookupGraphRuns(runsDeps.root, { runId, prefix: true });
        debug.log('graph.runs', 'status', { count: matches.length, unreadable, alive: matches.filter((state) => alive(state) === true).length });
        if (matches.length !== 1) {
          if (matches.length) console.error(`ambiguous run id: ${runId}\n${matches.map((state) => `${state.graphId}/${state.runId}`).join('\n')}`);
          else console.error(`no run: ${runId}`);
          warning(unreadable);
          process.exitCode = 1;
          return;
        }
        const state = matches[0]!;
        const failedVerb = state.status === 'failed' && state.graphId.startsWith('verb-');
        const reason = failedVerb ? state.reason : undefined;
        const detail = { ...row(state), ...(reason ? { reason } : {}), nodes: state.nodes.map((node) => {
          const report = lastJsonObject(node.output);
          const summary = report?.summary ?? (failedVerb && report?.outcome === 'failed' ? node.reason : undefined);
          return { nodeId: node.nodeId, ok: node.ok, exit: node.exit,
            ...(node.reason === undefined ? {} : { reason: node.reason }),
            summary: typeof summary === 'string' ? summary.slice(0, 300) : null };
        }), pending: state.pending ?? null, resume: state.resume ?? null };
        if (opts.json) await writeStdoutJson(JSON.stringify(detail) + '\n');
        else {
          console.log(`${detail.runId} · ${detail.graphId} · ${detail.status} · alive=${detail.alive}`);
          if (reason) console.log(`reason: ${reason}`);
          for (const node of detail.nodes) console.log(`  ${node.nodeId} · ok=${node.ok} · exit=${node.exit ?? '-'} · ${node.reason ?? node.summary ?? '-'}`);
          console.log(`pending: ${JSON.stringify(detail.pending)}`);
          console.log(`resume: ${JSON.stringify(detail.resume)}`);
        }
        warning(unreadable);
      } catch (error) {
        console.error(`graph runs status: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  graph.command('subscribe <graph_id>')
    .description('Subscribe externally to node-change events across all runs of a graph (msg, webhook, or sse)')
    .option('--to <seat>', 'Subscriber seat address (msg channel)')
    .option('--webhook <url>', 'External webhook URL (webhook channel)')
    .option('--sse <subscriber_id>', 'External SSE subscriber identifier (sse channel)')
    .option('--run <run_id>', 'Optional run_id scope (omit to subscribe across all runs of this graph)')
    .option('--type <type>', 'Event type (defaults to node-end)')
    .option('--node <node_id>', 'Filter by source node id')
    .option('--outcome <outcome>', 'Filter by node outcome')
    .option('--json', 'Print the created subscription as JSON')
    .action(async (graphId: string, opts: {
      to?: string; webhook?: string; sse?: string; run?: string; type?: string; node?: string; outcome?: string; json?: boolean;
    }) => {
      try {
        const chosen: Array<{ channel: GraphExternalSubscriptionChannel; target: string }> = [
          ...(opts.to ? [{ channel: 'msg' as const, target: opts.to }] : []),
          ...(opts.webhook ? [{ channel: 'webhook' as const, target: opts.webhook }] : []),
          ...(opts.sse ? [{ channel: 'sse' as const, target: opts.sse }] : []),
        ];
        if (chosen.length !== 1) throw new Error('specify exactly one of --to, --webhook, or --sse');
        const { channel, target } = chosen[0]!;
        const match: Record<string, string> = {
          ...(opts.node ? { nodeId: opts.node } : {}),
          ...(opts.outcome ? { outcome: opts.outcome } : {}),
        };
        const sub = saveGraphExternalSubscription(runsDeps.root ?? effectiveInstanceRoot(), {
          graphId,
          ...(opts.run ? { runId: opts.run } : {}),
          channel,
          target,
          ...(opts.type ? { type: opts.type } : {}),
          ...(Object.keys(match).length ? { match } : {}),
        });
        if (opts.json) await writeStdoutJson(JSON.stringify(sub) + '\n');
        else console.log(`${sub.graphId}: ${sub.id} (${sub.channel} -> ${sub.target}) subscribed to ${sub.type}`);
      } catch (error) {
        console.error(`graph subscribe: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  graph.command('subscriptions <graph_id>')
    .description('List active external node-change subscriptions for a graph')
    .option('--run <run_id>', 'Filter to subscriptions applicable to this run_id')
    .option('--json', 'Print subscriptions as JSON')
    .action(async (graphId: string, opts: { run?: string; json?: boolean }) => {
      try {
        const subs = listGraphExternalSubscriptions(runsDeps.root ?? effectiveInstanceRoot(), graphId, opts.run);
        if (opts.json) await writeStdoutJson(JSON.stringify({ graphId, subscriptions: subs }) + '\n');
        else if (subs.length === 0) console.log(`${graphId}: no external subscriptions`);
        else for (const s of subs) console.log(`${s.id} · ${s.channel} -> ${s.target} · ${s.type}${s.match ? ` · ${JSON.stringify(s.match)}` : ''}`);
      } catch (error) {
        console.error(`graph subscriptions: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  graph.command('status <graph_id>')
    .option('--json', 'Print latest run state as JSON')
    .action(async (graphId: string, opts: { json?: boolean }) => {
      try {
        const state = latestGraphRun(graphId, runsDeps.root);
        if (opts.json) await writeStdoutJson(JSON.stringify(state) + '\n');
        else console.log(state ? `${state.graphId} ${state.runId}: ${state.status} (${state.path.join(' → ')})${state.reason ? ` — ${state.reason}` : ''}${state.pending ? ` — ${state.pending.message}` : ''}` : `no runs: ${graphId}`);
        if (!state) process.exitCode = 1;
      } catch (error) {
        console.error(`graph status: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
}
