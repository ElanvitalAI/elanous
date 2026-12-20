import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { requestEls } from '../els/client.js';
import { elsSocketPath } from '../els/protocol.js';
import { shellQuote } from '../els/runtime-adapters/common.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { createHandFleetDriver, handExitScreenReason } from '../worker/fleet-hand.js';
import { loadWorkerFleetPolicy } from '../worker/fleet.js';
import { verbProvenance } from './verb-provenance.js';
import { lastJsonObject } from './runner-primitives.js';
import { checkVerbPayload, resolveVerb, shippedVerbCatalog, standaloneVerbUnit } from './verb-catalog.js';
import type { PaneStatus } from '../els/pane-status.js';
import type { GraphRunState } from './runner-types.js';
import type { InProcessHandler, InProcessHandlerResult } from './in-process-registry.js';

export interface VerbOnHandTabPorts {
  open(input: { workspace: string; cwd: string; runtime: string; title: string; command: readonly string[]; owner: string }): Promise<{ pane: string; delivered: boolean }>;
  status(pane: string): Promise<PaneStatus>;
  readScreen?(pane: string): Promise<string | undefined>;
  readRun(graphId: string, runId: string): Promise<GraphRunState | undefined>;
  now(): number;
  wait(signal?: AbortSignal): Promise<void>;
}

const RUNTIMES = ['eln', 'codex', 'claude', 'agy'] as const;
const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));

const policyPath = join(import.meta.dir, '../../graphs/policies/verb-on-hand-tab.yaml');
function loadHandVerbPolicy() {
  const raw: unknown = parseYaml(readFileSync(policyPath, 'utf8'));
  if (!object(raw) || raw.version !== 1) throw new Error('Invalid hand verb policy version');
  const policy = raw;
  function positiveInteger(key: string): number {
    const value = policy[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error('Invalid hand verb policy: ' + key);
    return value;
  }
  return { stallSeconds: positiveInteger('screen_stall_seconds'), timeoutMs: positiveInteger('observation_timeout_ms'),
    pollMs: positiveInteger('poll_interval_ms') };
}

export function createVerbOnHandTabHandler(ports: VerbOnHandTabPorts, root?: string, policy = loadHandVerbPolicy(), handPolicy = loadWorkerFleetPolicy().drivers.hand!): InProcessHandler {
  return async ({ input, runId, graphId, nodeId, signal, reportProgress, verifiedOwnerId }) => {
    const fail = (error: string): InProcessHandlerResult => ({ ok: false, outcome: 'failed', error });
    if (!object(input)) return fail('A verb hand needs an input object');
    const { verb, workspace, runtime = 'eln', ask, context, prior } = input;
    if (typeof verb !== 'string' || typeof workspace !== 'string' || !workspace.trim()
      || typeof runtime !== 'string' || !RUNTIMES.some(name => name === runtime)
      || !object(context) || typeof context.workdir !== 'string' || !isAbsolute(context.workdir)
      || typeof ask !== 'string' || !ask.trim() || !object(prior)) {
      return fail('Supply a verb, workspace, hand runtime, ask, absolute context.workdir, and prior object');
    }
    const { catalog } = shippedVerbCatalog();
    const entry = catalog && resolveVerb(catalog, verb);
    if (!catalog || !entry) return fail('The verb must resolve in the shipped catalog');
    // The generic make unit needs an injected maker. The document variant has a standalone recipe.
    const unit = standaloneVerbUnit(catalog, entry.verb);
    if (!unit) return fail('The standalone make unit could not be resolved');
    const inputs: Record<string, unknown> = { ask, context, prior };
    const payload = Object.fromEntries(unit.inputs.map(field => [field, inputs[field]]));
    const problems = checkVerbPayload(catalog, entry.verb, 'inputs', payload);
    if (problems.length) return fail(problems.join(', '));

    const unitGraphId = unit.call.split('@')[0]!;
    const identity = JSON.stringify([graphId, runId, nodeId, unit.call, runtime, workspace, payload]);
    const launchKey = 'hand-verb:' + createHash('sha256').update(identity).digest('hex');
    // Graph CLI's launch identity deduplicates the effect if a hand repeats the command.
    const command = ['eln', ...(root ? ['--config-dir', root] : []), 'graph', 'run', unit.path,
      '--launch-key', launchKey, '--input', JSON.stringify(payload)];
    const commandSha = createHash('sha256').update(launchKey).digest('hex');
    const expectedRunId = 'launch-' + commandSha.slice(0, 32);
    const title = entry.verb + ' ' + expectedRunId;
    let pane: string | undefined;
    let delivered = false;
    let exited = false;
    let restarts = 0;
    let startupExit: { pane: string; screenReason: string } | undefined;
    let screenReason: string | undefined;
    const restart = handPolicy.startupRestart;
    const finish = (outcome: string, reason: string, value?: Record<string, unknown>, error?: string): InProcessHandlerResult => ({
      ok: outcome === 'done' || outcome === 'rework',
      outcome,
      ...(error ? { error } : {}),
      ...(value ? { result: value.result, undo: value.undo } : {}),
      evidence: { verb: entry.verb, runtime, pane, childRunId: expectedRunId, reason,
        ...verbProvenance('hand-tab', pane, value?.evidence),
        ...(startupExit ? { startupExit } : {}),
        ...(screenReason ? { screenReason } : {}),
        ...(value ? { unitEvidence: value.evidence } : {}) },
    });
    const deadline = ports.now() + policy.timeoutMs;

    try {
      while (!signal?.aborted) {
        const child = await ports.readRun(unitGraphId, expectedRunId);
        if (child) {
          if (child.dryRun || child.graphPath !== unit.path || child.launchKeySha256 !== commandSha
            || !isDeepStrictEqual(child.input, payload)) return finish('failed', 'invalid-child-receipt');
          const exit = child.path.at(-1);
          if (child.status === 'awaiting-approval' || exit === 'needs-human') return finish('needs-human', 'approval-pending');
          if (child.status === 'done') {
            if (exit !== 'done' && exit !== 'rework') return finish('failed', 'unexpected-child-exit');
            for (const node of [...child.nodes].reverse()) {
              if (!node.ok || !node.executed) continue;
              const raw = lastJsonObject(node.output) ?? node.output;
              if (!object(raw) || !unit.outputs.every(field => Object.hasOwn(raw, field))) continue;
              const value = Object.fromEntries(unit.outputs.map(field => [field, raw[field]]));
              if (!checkVerbPayload(catalog, entry.verb, 'outputs', value).length) return finish(exit, 'verified-child-receipt', value);
            }
            return finish('failed', 'missing-unit-output');
          }
          if (child.status !== 'running') return finish('failed', 'child-' + child.status);
          // An existing in-flight receipt can outlive the caller. Do not open a second tab.
          if (!pane) return finish('needs-human', 'child-already-running');
        }
        if (exited && pane) {
          if (restart?.runtime === runtime && ports.readScreen) {
            const line = handExitScreenReason(await ports.readScreen(pane).catch(() => undefined), handPolicy);
            if (!child && line?.endsWith(restart.exitLineSuffix) && restarts < restart.maxRestarts
              && !signal?.aborted && ports.now() < deadline) {
              startupExit = { pane, screenReason: line };
              restarts += 1;
              pane = undefined;
              delivered = false;
              exited = false;
              continue;
            }
            if (startupExit) screenReason = line;
          }
          return finish('failed', 'tab-exited');
        }
        if (ports.now() >= deadline) return finish('needs-human', 'observation-deadline');
        if (!pane) {
          ({ pane, delivered } = await ports.open({ workspace, cwd: context.workdir, runtime, title,
            owner: verifiedOwnerId ?? graphId, command }));
          await reportProgress?.({ phase: 'materialize', note: `Started ${entry.verb} in hand tab ${pane}` });
        }
        const status = await ports.status(pane);
        if (status.pane !== pane) return finish('needs-human', 'unknown-tab-state');
        if (status.state === 'exited') {
          // A short-lived CLI may write its terminal receipt between the ledger and pane reads.
          exited = true;
          continue;
        }
        if (status.state === 'blocked') return finish('needs-human', status.waitsFor === 'approval' ? 'approval-pending' : 'tab-blocked');
        if (!delivered) return finish('needs-human', 'task-delivery-unconfirmed');
        if (status.lastOutputAgoSec !== null && status.lastOutputAgoSec >= policy.stallSeconds) {
          return finish('needs-human', 'screen-stalled');
        }
        await ports.wait(signal);
      }
    } catch (error) {
      if (!signal?.aborted) return finish('needs-human', 'hand-observation-unavailable', undefined,
        error instanceof Error ? error.message : 'Hand tab request failed');
    }
    return finish('needs-human', 'observation-cancelled');
  };
}

/** Test seam: replace pane/ledger ports without importing the live els or ACP client. */
export const verbOnHandTabPortsForTest: { current?: VerbOnHandTabPorts } = {};

export const verbOnHandTabHandler: InProcessHandler = async context => {
  if (verbOnHandTabPortsForTest.current) {
    return createVerbOnHandTabHandler(verbOnHandTabPortsForTest.current)(context);
  }
  const root = effectiveInstanceRoot();
  const socket = elsSocketPath(root);
  const fleet = createHandFleetDriver(operation => requestEls(socket, operation));
  const policy = loadHandVerbPolicy();
  const fleetPolicy = loadWorkerFleetPolicy();
  const status = async (pane: string): Promise<PaneStatus> => {
    const response = await requestEls(socket, { op: 'status', pane });
    if (response.exitCode !== 0) throw new Error(response.message);
    return JSON.parse(response.message) as PaneStatus;
  };
  return createVerbOnHandTabHandler({
    async open({ workspace, cwd, runtime, title, command, owner }) {
      // Elanous can execute its own graph in the PTY without an interactive model turn.
      if (runtime === 'eln') {
        const receipt = await requestEls(socket, { op: 'new', ws: workspace, cwd, title, command });
        if (receipt.exitCode !== 0) throw new Error(receipt.message);
        const opened: unknown = JSON.parse(receipt.message);
        if (!object(opened) || typeof opened.pane !== 'string' || !opened.pane) throw new Error('els did not return a pane ID');
        return { pane: opened.pane, delivered: true };
      }
      const goal = 'Run this exact Elanous verb command once and report its run ID. Preserve all approval requests.\n' +
        command.map(shellQuote).join(' ');
      const { ref: pane } = await fleet.spawn({ owner, params: { ws: workspace, cwd, runtime, title } },
        fleetPolicy.drivers.hand!, () => {}, fleetPolicy);
      // The runtime may still be starting. Wait for its prompt before delivering anything.
      const readyBy = performance.now() + policy.stallSeconds * 1_000;
      try {
        while (!context.signal?.aborted && performance.now() < readyBy) {
          const current = await status(pane);
          if (current.state === 'blocked' || current.state === 'exited') break;
          if (current.state === 'idle' || current.state === 'working') {
            const receipt = await requestEls(socket, { op: 'do', pane, text: goal, from: owner });
            return { pane, delivered: receipt.exitCode === 0 };
          }
          await delay(policy.pollMs, undefined, { signal: context.signal });
        }
      } catch { /* keep the pane address on an interrupted or unconfirmed delivery */ }
      return { pane, delivered: false };
    },
    status,
    async readScreen(pane) {
      const response = await requestEls(socket, { op: 'read', pane });
      return response.exitCode === 0 ? response.message : undefined;
    },
    async readRun(graphId, runId) {
      const { readGraphRun } = await import('./runner.js');
      try { return readGraphRun(graphId, runId, root); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return undefined;
      }
    },
    now: () => performance.now(),
    wait: signal => delay(policy.pollMs, undefined, { signal }),
  }, root, policy, fleetPolicy.drivers.hand!)(context);
};
