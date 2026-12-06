// RLA-SUPERVISOR-ARG-GRAPH — RLA primary and macrophage healer execute ARG lifecycle with retry edge, rollback, MRTR approval, escalation, and fail-closed error handling
// Evidence for RLA-SUPERVISOR-ARG-GRAPH: drives the real release-loop YAML, RLA loop card, supervisor graph,
// runArgSupervisorTick, and incident-claim escalation against isolated directories in ctx.universeRoot.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { runArgSupervisorTick, type ArgMutationState, type ArgSupervisorPorts } from '../../../graph-runner/arg-supervisor.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { claimIncident, createMemoryIncidentClaimStore } from '../../../supervision/incident-claim.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const RELEASE_GRAPH_PATH = join(REPO_ROOT, 'graphs/release/release-loop.yaml');
const RLA_LOOP_PATH = join(REPO_ROOT, 'graphs/release/rla/loop.yaml');
const RLA_SUPERVISOR_PATH = join(REPO_ROOT, 'graphs/release/rla/supervisor.yaml');
const EDGE_VOCAB_PATH = join(REPO_ROOT, 'graphs/release/release-edge-vocabulary.yaml');
const MACROPHAGE_SUB_PATH = join(REPO_ROOT, 'graphs/release/macrophage-subscriber.yaml');

interface LedgerRecord {
  readonly supervisorId?: string;
  readonly targetGraphId?: string;
  readonly targetRunId?: string;
  readonly gateEventId?: string;
  readonly verb?: string;
  readonly outcome?: string;
  readonly evidence?: string;
  readonly beforeRevision?: number;
  readonly graphRevision?: number | null;
  readonly durability?: string;
}

function readLedger(root: string): LedgerRecord[] {
  const path = join(root, 'graph-supervisors/actions.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LedgerRecord);
}

const okPort = () => ({ outcome: 'ok' as const, evidence: 'simulated' });

const RETRY_EFFECT = {
  kind: 'retry-edge' as const,
  from: 'gate-triage',
  to: 'gate',
  triggerEvent: 'release.gate.failed',
  rationale: 'same-run Pod retry',
};

function makePorts(override: Partial<ArgSupervisorPorts> = {}): ArgSupervisorPorts {
  return {
    observe: okPort,
    propose: () => ({ ...okPort(), effect: RETRY_EFFECT }),
    validate: okPort,
    verify: okPort,
    ...override,
  };
}

function fail(reason: string, detail?: unknown): { readonly ok: false; readonly diff: string; readonly reason: string } {
  const diff = detail === undefined ? reason : `${reason}: ${JSON.stringify(detail).slice(0, 600)}`;
  return { ok: false, diff, reason };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RLA-SUPERVISOR-ARG-GRAPH',
    title: 'RLA primary and macrophage healer execute ARG lifecycle with retry edge, rollback, MRTR approval, escalation, and fail-closed error handling',
    async run(ctx) {
      const seedTag = `s${ctx.seed}`;

      // 1. Verify supervisor declarations, loop.yaml sections, and reused packs/subscribers.
      ctx.recorder.step('verify-declarations-and-reuse');
      const releaseYaml = readFileSync(RELEASE_GRAPH_PATH, 'utf8');
      const parsedRelease = parseGraphTemplateYaml(releaseYaml, RELEASE_GRAPH_PATH);
      if (parsedRelease.errors.length > 0 || !parsedRelease.template) {
        return fail('release-loop.yaml failed validation', parsedRelease.errors);
      }
      const supervisors = parsedRelease.template.supervisors ?? [];
      const rlaDecl = supervisors.find((s) => s.ref === 'loop:rla@1');
      const macDecl = supervisors.find((s) => s.ref === 'loop:macrophage@1');
      if (rlaDecl?.role !== 'primary' || macDecl?.role !== 'healer') {
        return fail('release-loop.yaml does not declare loop:rla@1 primary and loop:macrophage@1 healer', supervisors);
      }
      const loopCard = parseYaml(readFileSync(RLA_LOOP_PATH, 'utf8')) as Record<string, unknown>;
      const supervisorGraph = parseGraphTemplateYaml(readFileSync(RLA_SUPERVISOR_PATH, 'utf8'), RLA_SUPERVISOR_PATH);
      const edgeVocab = parseYaml(readFileSync(EDGE_VOCAB_PATH, 'utf8')) as { edges?: Record<string, unknown> };
      const macSub = parseYaml(readFileSync(MACROPHAGE_SUB_PATH, 'utf8')) as { nodes?: Array<{ subscribes?: unknown[] }> };
      const hasLoopSections = Boolean(
        loopCard?.card && loopCard?.triggers && loopCard?.authority && loopCard?.policy &&
        Array.isArray(loopCard?.knowledgePacks) && loopCard.knowledgePacks.includes('../release-edge-vocabulary.yaml') &&
        loopCard.knowledgePacks.includes('../macrophage-subscriber.yaml') &&
        loopCard?.templateMemory && loopCard?.prompt && loopCard?.graph === './supervisor.yaml' &&
        loopCard?.supervisor && !supervisorGraph.errors.length &&
        edgeVocab?.edges?.retry && Array.isArray(macSub?.nodes?.[0]?.subscribes),
      );
      if (!hasLoopSections) {
        return fail('RLA loop.yaml or reused vocabulary/subscriber packs incomplete', loopCard);
      }
      ctx.recorder.event('declarations.verified', {
        supervisors: supervisors.map((s) => ({ ref: s.ref, role: s.role })),
        knowledgePacks: loopCard.knowledgePacks,
      });

      // 2. Injected release-gate failure -> observe -> propose -> validate -> apply(rev+1) -> verify -> done (1 retry edge).
      ctx.recorder.step('gate-failure-retry-edge');
      const retryRoot = join(ctx.universeRoot, 'retry-pass');
      mkdirSync(retryRoot, { recursive: true });
      const gateSource = [
        'graph_id: release-gate-sim',
        'version: 1',
        'entry_node: gate',
        'terminal_nodes: [done, failed]',
        'nodes:',
        "  - { node_id: gate, kind: gate, recipe: 'cmd:gate', max_visits: 1 }",
        '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
        '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
        'edges:',
        '  - { from: gate, on: outcome, map: { ok: done, fail: failed } }',
      ].join('\n');
      const gateGraphPath = join(retryRoot, 'gate-sim.yaml');
      writeFileSync(gateGraphPath, gateSource);
      writeFileSync(join(retryRoot, 'recipes.yaml'), 'gate: { command: "sim:gate" }\n');
      const failedRun = await runGraph(gateGraphPath, {
        deps: { root: retryRoot, runBash: async () => ({ exitCode: 0, stdout: '{"outcome":"fail"}', stderr: '' }) },
        quiet: true,
      });
      if (failedRun.status !== 'failed' || JSON.stringify(failedRun.path) !== JSON.stringify(['gate', 'failed'])) {
        return fail('injected release-gate failure did not reach failed', failedRun.path);
      }
      const retryBefore: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [] };
      const retryResult = await runArgSupervisorTick({
        loopPath: RLA_LOOP_PATH,
        root: retryRoot,
        targetGraphId: 'release-loop',
        targetRunId: failedRun.runId,
        gateEventId: `gate-failed-${seedTag}`,
        graphRevision: 1,
        operation: 'reroute',
        mutableState: retryBefore,
        ports: makePorts({
          observe: () => ({ outcome: failedRun.status === 'failed' ? 'ok' : 'fail', evidence: 'gate failed in sim' }),
        }),
      });
      const retryLedger = readLedger(retryRoot);
      const retryVerbs = retryLedger.map((item) => item.verb);
      const retryApply = retryLedger.find((item) => item.verb === 'apply');
      if (
        JSON.stringify(retryResult.graphRun.path) !== JSON.stringify(['observe', 'propose', 'validate', 'apply', 'verify', 'done']) ||
        retryBefore.graphRevision !== 2 ||
        (retryBefore.adaptiveGraphEdges?.length ?? 0) !== 1 ||
        retryBefore.adaptiveGraphEdges?.[0]?.from !== 'gate-triage' ||
        retryBefore.adaptiveGraphEdges?.[0]?.to !== 'gate' ||
        retryApply?.beforeRevision !== 1 ||
        retryApply?.graphRevision !== 2 ||
        JSON.stringify(retryVerbs) !== JSON.stringify(['claim', 'observe', 'propose', 'validate', 'apply', 'verify'])
      ) {
        return fail('ARG lifecycle did not apply exactly one retry edge at graphRevision+1', {
          path: retryResult.graphRun.path,
          revision: retryBefore.graphRevision,
          edges: retryBefore.adaptiveGraphEdges,
          verbs: retryVerbs,
        });
      }
      ctx.recorder.event('arg.retry-applied', {
        beforeRevision: 1,
        afterRevision: retryBefore.graphRevision,
        edgeCount: retryBefore.adaptiveGraphEdges?.length,
        ledgerEntries: retryLedger.length,
      });

      // 3. Human approval represented as MRTR input_required and approval wait recorded without mutation.
      ctx.recorder.step('mrtr-approval-wait');
      const mrtrRoot = join(ctx.universeRoot, 'mrtr-wait');
      const mrtrState: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [] };
      const mrtrCheckNode = `sim-check-${seedTag}`;
      const mrtrResult = await runArgSupervisorTick({
        loopPath: RLA_LOOP_PATH,
        root: mrtrRoot,
        targetGraphId: 'release-loop',
        targetRunId: `mrtr-${seedTag}`,
        gateEventId: `mrtr-event-${seedTag}`,
        graphRevision: 1,
        operation: 'add-node',
        mutableState: mrtrState,
        ports: makePorts({
          propose: () => ({ ...okPort(), effect: { kind: 'node', nodeId: mrtrCheckNode } }),
        }),
      });
      const mrtrLedger = readLedger(mrtrRoot);
      const mrtrApply = mrtrLedger.find((item) => item.verb === 'apply');
      if (
        mrtrResult.resultType !== 'input_required' ||
        mrtrResult.graphRun.path.at(-1) !== 'needs-human' ||
        mrtrResult.inputRequests?.[0]?.kind !== 'approval' ||
        mrtrState.graphRevision !== 1 ||
        (mrtrState.adaptiveGraphEdges?.length ?? 0) !== 0 ||
        mrtrApply?.outcome !== 'input_required'
      ) {
        return fail('MRTR input_required did not pause cleanly with approval wait recorded', {
          resultType: mrtrResult.resultType,
          path: mrtrResult.graphRun.path,
          revision: mrtrState.graphRevision,
          mrtrApply,
        });
      }
      ctx.recorder.event('arg.mrtr-input-required', {
        resultType: mrtrResult.resultType,
        requestState: mrtrResult.requestState,
        inputRequests: mrtrResult.inputRequests,
      });

      // 4. Injected verification failure -> exactly 1 rollback restoring before-graph.
      ctx.recorder.step('verification-failure-rollback');
      const rbRoot = join(ctx.universeRoot, 'verify-rollback');
      const rbState: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [] };
      const rbResult = await runArgSupervisorTick({
        loopPath: RLA_LOOP_PATH,
        root: rbRoot,
        targetGraphId: 'release-loop',
        targetRunId: `rb-${seedTag}`,
        gateEventId: `rb-event-${seedTag}`,
        graphRevision: 1,
        operation: 'reroute',
        mutableState: rbState,
        ports: makePorts({
          verify: () => ({ outcome: 'fail', evidence: 'injected verification failure' }),
        }),
      });
      const rbLedger = readLedger(rbRoot);
      const rbEntries = rbLedger.filter((item) => item.verb === 'rollback');
      const rbApply = rbLedger.find((item) => item.verb === 'apply');
      if (
        JSON.stringify(rbResult.graphRun.path) !== JSON.stringify(['observe', 'propose', 'validate', 'apply', 'verify', 'rollback', 'failed']) ||
        rbState.graphRevision !== 1 ||
        (rbState.adaptiveGraphEdges?.length ?? 0) !== 0 ||
        rbApply?.graphRevision !== 2 ||
        rbEntries.length !== 1 ||
        rbEntries[0]?.beforeRevision !== 2 ||
        rbEntries[0]?.graphRevision !== 1
      ) {
        return fail('verification failure did not execute exactly one rollback to graphRevision 1', {
          path: rbResult.graphRun.path,
          revision: rbState.graphRevision,
          edges: rbState.adaptiveGraphEdges,
          rbEntries,
        });
      }
      ctx.recorder.event('arg.verify-rollback', {
        appliedRevision: rbApply?.graphRevision,
        rollbackCount: rbEntries.length,
        restoredRevision: rbState.graphRevision,
      });

      // 5. Supervisor-tick silence -> exactly 1 escalation.
      ctx.recorder.step('supervisor-tick-silence-escalation');
      const escRoot = join(ctx.universeRoot, 'silence-escalation');
      const claimStore = ctx.recorder.wrapClaimStore(createMemoryIncidentClaimStore());
      const ownerOrder = ['loop:macrophage@1', 'loop:rla@1'] as const;
      const incidentId = `release-loop:esc-${seedTag}:silence-${seedTag}`;
      let nowMs = 10_000;
      const initialClaim = await claimIncident(claimStore, {
        incidentId,
        ownerLoopRef: ownerOrder[0],
        ownerOrder,
        now: () => nowMs,
        leaseMs: 1_000,
      });
      if (initialClaim.disposition !== 'claimed') {
        return fail('initial claim did not succeed', initialClaim);
      }
      nowMs = 11_500; // Prior owner silent past 1000ms lease -> escalates to loop:rla@1
      const escState: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [] };
      const escResult = await runArgSupervisorTick({
        loopPath: RLA_LOOP_PATH,
        root: escRoot,
        targetGraphId: 'release-loop',
        targetRunId: `esc-${seedTag}`,
        gateEventId: `silence-${seedTag}`,
        graphRevision: 1,
        operation: 'reroute',
        mutableState: escState,
        incidentClaim: { store: claimStore, ownerOrder, now: () => nowMs, leaseMs: 1_000 },
        ports: makePorts(),
      });
      const escLedger = readLedger(escRoot);
      const escClaims = escLedger.filter((item) => item.verb === 'claim' && item.outcome === 'escalated');
      if (escResult.resultType !== 'complete' || escClaims.length !== 1) {
        return fail('supervisor-tick silence did not produce exactly one escalation', {
          resultType: escResult.resultType,
          escClaims,
        });
      }
      ctx.recorder.event('arg.silence-escalation', { escalationCount: escClaims.length, ledger: escClaims[0] });

      // 6. Failure paths: validation failure, graph-read failure, graph-write failure, ledger-write failure.
      ctx.recorder.step('failure-paths');

      // 6a. Validation failure leaves graph unchanged and records failure.
      const valRoot = join(ctx.universeRoot, 'validate-fail');
      const valState: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [] };
      const valResult = await runArgSupervisorTick({
        loopPath: RLA_LOOP_PATH,
        root: valRoot,
        targetGraphId: 'release-loop',
        targetRunId: `val-${seedTag}`,
        gateEventId: `val-event-${seedTag}`,
        graphRevision: 1,
        operation: 'reroute',
        mutableState: valState,
        ports: makePorts({ validate: () => ({ outcome: 'fail', evidence: 'policy check rejected' }) }),
      });
      const valLedger = readLedger(valRoot);
      if (
        JSON.stringify(valResult.graphRun.path) !== JSON.stringify(['observe', 'propose', 'validate', 'failed']) ||
        valState.graphRevision !== 1 ||
        (valState.adaptiveGraphEdges?.length ?? 0) !== 0 ||
        !valLedger.some((item) => item.verb === 'validate' && item.outcome === 'fail')
      ) {
        return fail('validation failure mutated graph or missed failure record', {
          path: valResult.graphRun.path,
          revision: valState.graphRevision,
          valLedger,
        });
      }

      // 6b. Graph-read failure records/throws error without applying changes.
      const readRoot = join(ctx.universeRoot, 'graph-read-fail');
      const readState: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [] };
      let readThrew = false;
      try {
        await runArgSupervisorTick({
          loopPath: join(ctx.universeRoot, 'nonexistent-loop.yaml'),
          root: readRoot,
          targetGraphId: 'release-loop',
          targetRunId: `read-${seedTag}`,
          gateEventId: `read-event-${seedTag}`,
          graphRevision: 1,
          operation: 'reroute',
          mutableState: readState,
          ports: makePorts(),
        });
      } catch {
        readThrew = true;
      }
      if (!readThrew || readState.graphRevision !== 1 || (readState.adaptiveGraphEdges?.length ?? 0) !== 0) {
        return fail('graph-read failure did not fail cleanly without applying changes', { readThrew, readState });
      }

      // 6c. Graph-write (persist) failure is never reported as success.
      const writeFailRoot = join(ctx.universeRoot, 'graph-write-fail');
      const writeFailState: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [] };
      let writeThrew = false;
      let persistWrites = 0;
      try {
        await runArgSupervisorTick({
          loopPath: RLA_LOOP_PATH,
          root: writeFailRoot,
          targetGraphId: 'release-loop',
          targetRunId: `write-${seedTag}`,
          gateEventId: `write-event-${seedTag}`,
          graphRevision: 1,
          operation: 'reroute',
          mutableState: writeFailState,
          ports: makePorts({
            verify: () => ({ outcome: 'fail', evidence: 'force rollback persist fail' }),
            persist: () => {
              if (++persistWrites === 2) throw new Error('disk unavailable');
            },
          }),
        });
      } catch {
        writeThrew = true;
      }
      const writeFailRollback = readLedger(writeFailRoot).find((item) => item.verb === 'rollback');
      if (!writeThrew || writeFailRollback?.durability !== 'unknown' || writeFailRollback?.graphRevision !== null) {
        return fail('graph-write failure was reported as success or omitted unknown durability', { writeThrew, writeFailRollback });
      }

      // 6d. Ledger-write failure restores graph and is never reported as success.
      const ledgerFailRoot = join(ctx.universeRoot, 'ledger-write-fail');
      const ledgerFailState: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [] };
      const ledgerFile = join(ledgerFailRoot, 'graph-supervisors/actions.jsonl');
      let ledgerThrew = false;
      let ledgerPersistCount = 0;
      try {
        await runArgSupervisorTick({
          loopPath: RLA_LOOP_PATH,
          root: ledgerFailRoot,
          targetGraphId: 'release-loop',
          targetRunId: `ledger-${seedTag}`,
          gateEventId: `ledger-event-${seedTag}`,
          graphRevision: 1,
          operation: 'reroute',
          mutableState: ledgerFailState,
          ports: makePorts({
            persist: () => {
              if (++ledgerPersistCount === 1) {
                rmSync(ledgerFile);
                mkdirSync(ledgerFile);
              }
            },
          }),
        });
      } catch (error) {
        ledgerThrew = String(error).includes('ARG ledger write failed; graph restored');
      }
      if (!ledgerThrew || ledgerFailState.graphRevision !== 1 || (ledgerFailState.adaptiveGraphEdges?.length ?? 0) !== 0) {
        return fail('ledger-write failure did not fail closed and restore graph', { ledgerThrew, ledgerFailState });
      }

      ctx.recorder.event('failure-paths.verified', {
        validationFailedWithoutMutation: true,
        graphReadFailedWithoutMutation: readThrew,
        graphWriteFailedLoudly: writeThrew,
        ledgerWriteFailedAndRestored: ledgerThrew,
      });

      return { ok: true };
    },
  },
];
