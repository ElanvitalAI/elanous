// Usage: bun scripts/hetero-m1-live.ts --config-dir <test-root> --universe test --from <seat> [--body both]
// Requires an existing idle eln seat in this root's world ledger and a verified member session for remember.
// Keeps run ledgers, receipts and fixture artifacts for inspection; stops at explicit refusal, never grants approval.
import { m1VerbBodyView, renderM1VerbBodyView, verbBodyMatrix } from '../src/graph-runner/verb-body-matrix.js';
import { runSubagentVerb } from '../src/graph-runner/subagent-verb.js';
import type { BodyDoor } from '../src/graph-runner/body-handler.js';
import { Command } from 'commander';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parse } from 'yaml';
import { setElanousConfigDir } from '../src/elanous-config-dir.js';
import { spawnElanousBun } from '../src/instance/spawn-elanous.js';
import { resolveInstance } from '../src/instance/resolve.js';
import { requestEls } from '../src/els/client.js';
import { elsSocketPath } from '../src/els/protocol.js';
import { shellQuote } from '../src/els/runtime-adapters/common.js';
import { loadSeatRoles, seatRuleOf } from '../src/kit/seat-area/index.js';
import { foldWorld } from '../src/resource-ledger/world-registry.js';
import { readResourceLedger, resourceLedgerPath } from '../src/resource-ledger/resource-ledger.js';
import type { WorldActor } from '../src/resource-ledger/world-types.js';
import { createVerbOnHandTabHandler, type VerbOnHandTabPorts } from '../src/graph-runner/verb-on-hand-tab.js';
import { lastJsonObject, readGraphRun, runGraph } from '../src/graph-runner/runner.js';
import type { GraphRunOptions, GraphRunState } from '../src/graph-runner/runner-types.js';
import { shippedVerbCatalog, standaloneVerbUnit } from '../src/graph-runner/verb-catalog.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../src/worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../src/worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../src/worker/workdir-contract.js';
import { openTriggerRegistry, registerTrigger, retireTrigger, triggerDeclDefaults } from '../src/loops/trigger-registry.js';

const codeRoot = resolve(import.meta.dir, '..');
const object = (v: unknown): Record<string, any> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {};
export interface M1Options { configDir: string; universe: string; body?: string; from: string }
export interface M1Deps {
  subagentDoor?: BodyDoor;
  hand?: VerbOnHandTabPorts;
  childHost?: ChildHarnessHost;
  graphDeps?: GraphRunOptions['deps'];
  cli?: (argv: string[]) => Promise<string>;
  log?: (line: string) => void;
}

// World membership selects the seat; an authoritative pane observation must still say idle.
export function idleM1Tab(actors: readonly WorldActor[], panes: readonly Record<string, any>[], roles = loadSeatRoles()) {
  const candidates = panes.filter(p => p.state === 'idle' && p.activityState === 'idle' && typeof p.address === 'string' && typeof p.seat === 'string'
    && p.kind === 'eln' && !p.spaceCoordinator && seatRuleOf(p.seat, roles).rule.kind === 'hand'
    && seatRuleOf(p.seat, roles).rule.pool && actors.some(a => a.kind === 'pane' && a.registered && a.present
      && a.state === 'live' && a.purpose === p.title && a.owner === p.workspace));
  if (candidates.length === 0) throw new Error('No idle hand tab in the selected universe world ledger');
  const chosen = candidates[0]!;
  if (panes.filter(p => p.seat === chosen.seat).length !== 1) throw new Error('Ambiguous seat; select a unique idle tab');
  return chosen;
}

export async function runM1(options: M1Options, deps: M1Deps = {}) {
  if (!options.configDir?.trim() || !['test', 'ops-synthetic'].includes(options.universe))
    throw new Error('--config-dir and --universe test|ops-synthetic are required');
  const root = resolve(options.configDir);
  if (resolveInstance({ explicitFlagRoot: root }).kind !== 'test') throw new Error('Operating universe refused');
  mkdirSync(root, { recursive: true });
  if (resolveInstance({ explicitFlagRoot: realpathSync(root) }).kind !== 'test') throw new Error('Operating universe refused');
  if (!options.from?.trim()) throw new Error('--from is required for the official seat door');
  const bodies = options.body === undefined || options.body === 'both' ? ['hand-tab', 'child-harness', 'subagent'] : [options.body];
  if (bodies.some(b => !['hand-tab', 'child-harness', 'subagent'].includes(b))) throw new Error('Unknown body');
  setElanousConfigDir(root);
  const log = deps.log ?? console.log;
  const cli = deps.cli ?? (async args => {
    const child = spawnElanousBun(['--config-dir', root, ...args], { stateDir: root, cwd: root, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (status) throw new Error(`CLI exit ${status}: ${stderr || stdout}`);
    return stdout;
  });
  const raw = parse(readFileSync(join(codeRoot, 'graphs/policies/verb-on-hand-tab.yaml'), 'utf8'));
  const bounded = (key: string, max: number) => {
    if (!Number.isFinite(raw[key]) || raw[key] < 1) throw new Error('Invalid hand policy: ' + key);
    return Math.max(1, Math.min(max, Math.floor(raw[key])));
  };
  const policy = { timeoutMs: bounded('observation_timeout_ms', 3_600_000), pollMs: bounded('poll_interval_ms', 60_000),
    stallSeconds: bounded('screen_stall_seconds', 3_600) };
  const askEls = async (op: Parameters<typeof requestEls>[1]) => {
    const result = await requestEls(elsSocketPath(root), op);
    if (result.exitCode) throw new Error(result.message);
    return JSON.parse(result.message);
  };
  const readRun: VerbOnHandTabPorts['readRun'] = async (graph, id) => {
    try { return readGraphRun(graph, id, root); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  };
  const hand = deps.hand ?? {
    async open(request) {
      const world = foldWorld(readResourceLedger(resourceLedgerPath(root)), new Date());
      const tab = idleM1Tab(world.actors, (await askEls({ op: 'ls' })).panes);
      const status = await askEls({ op: 'status', pane: tab.address });
      if (status.state !== 'idle') throw new Error('Selected tab is no longer idle');
      await cli(['seat', 'say', tab.seat, 'Run this exact command once; preserve approvals and report the run ID.\n' + request.command.map(shellQuote).join(' '),
        '--from', options.from, '--due', new Date(Date.now() + policy.timeoutMs).toISOString(),
        '--done', 'The verb has a terminal graph receipt; report its run ID.', '--json']);
      return { pane: tab.address, delivered: true };
    },
    status: async pane => ({ ...await askEls({ op: 'status', pane }), pane }), readRun,
    now: () => performance.now(), wait: signal => delay(policy.pollMs, undefined, { signal }),
  } satisfies VerbOnHandTabPorts;
  const catalog = shippedVerbCatalog().catalog;
  if (!catalog) throw new Error('Missing verb catalog');
  const fleetPolicy = loadWorkerFleetPolicy();
  const driver = createChildHarnessFleetDriver(deps.childHost, { afterDone: null });
  const session = 'm1-' + randomUUID();
  const folder = join(root, session);
  mkdirSync(folder, { recursive: true });
  const marker = join(folder, 'ready.txt');
  writeFileSync(marker, 'Synthetic fixture ready\n');
  const failures: string[] = [];
  for (const body of bodies) {
    let handoff: Record<string, any> = {};
    for (const { verb } of catalog.verbs) {
      const unit = standaloneVerbUnit(catalog, verb)!;
      const graphId = unit.call.split('@')[0]!;
      const workdir = join(folder, body, verb);
      mkdirSync(workdir, { recursive: true });
      const triggerId = `${session}-${body}`;
      const context: Record<string, unknown> = { workdir, artifacts: join(workdir, 'artifacts'), ...({
        watch: { condition: { kind: 'watch', watch: 'file-exists:' + marker } },
        research: { tools: ['OmniSearch'] },
        decide: { options: [{ key: 'ready', requires: ['ready'] }] },
        make: { goal: 'Write a short synthetic fixture document named fixture.md. State that the fixture is ready.' },
        execute: { action: 'trigger.revive', params: { graphId: triggerId }, undo: { action: 'trigger.retire', graphId: triggerId } },
        verify: { artifacts: handoff.artifacts, handoff_in: handoff.handoff, handoff_ref: handoff.handoff_ref },
        remember: { write: [{ key: session, text: 'The synthetic M1 fixture reached the remember unit.' }] },
      } as Record<string, object>)[verb] };
      const input = { ask: verb === 'research' ? 'Find a cited source explaining Markdown headings.' : 'Handle the synthetic M1 fixture: ' + verb, context, prior: { ready: true } };
      let run: GraphRunState | undefined;
      let ref: string | undefined;
      let triggerPrepared = false;
      try {
        if (verb === 'execute') {
          const db = openTriggerRegistry(root);
          try {
            registerTrigger(db, { ...triggerDeclDefaults(), cutoverAfter: 0, graphId: triggerId, file: resolve(codeRoot, unit.path), owner: options.from,
              condition: { predicate: { kind: 'watch', watch: 'file-exists:' + join(folder, 'never-created') }, cooldownMin: 1, onMaxWait: 'card' },
              goal: { kind: 'file-mtime', path: marker } });
            retireTrigger(db, triggerId);
            triggerPrepared = true;
          } finally { db.close(); }
        }
        if (body === 'hand-tab') {
          const parent = await runGraph(join(codeRoot, 'graphs/work/verb-on-hand-tab.yaml'), { input: { ...input, verb, workspace: options.from }, quiet: true,
            deps: { ...deps.graphDeps, root, inProcessHandlers: { 'verb-on-hand-tab': createVerbOnHandTabHandler(hand, root, policy) } } });
          const evidence = object(lastJsonObject(parent.nodes[0]?.output)?.evidence);
          if (evidence.reason !== 'verified-child-receipt') throw new Error(JSON.stringify(evidence));
          run = readGraphRun(graphId, evidence.childRunId, root);
        } else if (body === 'subagent') {
          run = await runSubagentVerb({ unit, catalog, input, root, workdir, session, timeoutMs: policy.timeoutMs,
            deps: deps.graphDeps, door: deps.subagentDoor });
        } else {
          const contract = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: session, repo: folder, universe: 'test' }),
            stateRoot: root, configDir: root }, loadElanWorkdirPolicy());
          const capsule = await driver.spawn({ goal: input.ask, owner: options.from, params: {
            repo: folder, workdir: contract, deliverable: 'document', verb, context, prior: input.prior,
          } }, fleetPolicy.drivers['child-harness']!, () => {});
          ref = capsule.ref;
          const deadline = performance.now() + policy.timeoutMs;
          while (!driver.end(ref) && performance.now() < deadline) await delay(policy.pollMs);
          if (!driver.end(ref)) { await driver.stop(ref, 'M1 observation deadline'); throw new Error('Child observation deadline'); }
          await driver.cleanup!(ref, fleetPolicy.drivers['child-harness']!);
          const handback = driver.handoff(ref);
          if (!handback) throw new Error(driver.end(ref)?.reason ?? 'Missing child handoff');
          const receipt = JSON.parse(readFileSync(join(handback.artifactsDir, `verb.${verb}.json`), 'utf8'));
          run = readGraphRun(graphId, receipt.runId, root);
        }
        if (run.status !== 'done' || run.path.at(-1) !== 'done' || run.dryRun) throw new Error(`Terminal ${run.path.at(-1)}: ${run.reason ?? ''}`);
        if (verb === 'make') {
          const evidence = object(lastJsonObject([...run.nodes].reverse().find(n => n.ok && n.output && lastJsonObject(n.output)?.result !== undefined)?.output)?.evidence);
          const reference = object(evidence.handoff_ref);
          if (!reference.manifestPath) throw new Error('Make receipt has no handoff');
          handoff = { ...evidence, artifacts: reference.artifactsDir };
        }
        log(`${verb}\t${body}\t${run.runId}\treceipt=done`);
      } catch (error) {
        failures.push(`${verb}/${body}`);
        log(`${verb}\t${body}\t${run?.runId ?? '-'}\treceipt=failed ${String(error)}`);
      } finally {
        if (triggerPrepared) { const db = openTriggerRegistry(root); try { retireTrigger(db, triggerId); } finally { db.close(); } }
      }
    }
  }
  log(renderM1VerbBodyView(m1VerbBodyView(verbBodyMatrix(root))));
  if (failures.length) throw new Error('M1 incomplete: ' + failures.join(', '));
}

if (import.meta.main) {
  const command = new Command().requiredOption('--config-dir <dir>').requiredOption('--universe <universe>', 'test or ops-synthetic')
    .requiredOption('--from <seat>').option('--body <body>', 'both (all three), hand-tab, child-harness, or subagent', 'both');
  command.parse();
  await runM1(command.opts<M1Options>()).catch(error => { console.error(String(error)); process.exitCode = 1; });
}
