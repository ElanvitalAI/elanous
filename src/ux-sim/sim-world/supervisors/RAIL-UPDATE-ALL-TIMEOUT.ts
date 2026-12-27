// RAIL-UPDATE-ALL-TIMEOUT — a remote host that never answers must not hold the update-all rail past its node budget.
// The scene walks the real graphs/triggers/els-update-all.yaml edges through runUpdateAllStep and closes the real
// rail ledger (stage-ledger/rail.jsonl). Two remote hosts answer; one stays silent until the policy SSH budget fires.
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { runRemoteUpdate } from '../../../els/remote-update.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { loadIncidentPolicy, raise, readIncidents, resolve as resolveIncident, type IncidentIo } from '../../../kit/incident/index.js';
import { closeRequest, loadRailPolicy, openRequest, projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { runUpdateAllStep, type RailPort, type UpdateAllStep } from '../../../els/update-all-graph.js';
import { fileWaveIo } from '../../../els/update-all-wave.js';
import { loadUpdateAllPolicy, type UpdateAllDeps, type UpdatePane, type UpdateResultRow, type UpdateSeatRow } from '../../../els/update-all.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'RAIL-UPDATE-ALL-TIMEOUT';
const ROOT = resolve(import.meta.dir, '../../../..');
const DESIRED = 'c'.repeat(40);
const OLD = 'd'.repeat(40);
const RAIL_NODE_BUDGET_MS = 25 * 60 * 1000; // not-policy: the rail node cap this scene measures against (els-update-all-remote)

interface Graph { entry_node: string; terminal_nodes: string[]; edges: { from: string; map: Record<string, string> }[] }

interface WaveEvidence {
  readonly trail: readonly string[];
  readonly silent: UpdateResultRow | undefined;
  readonly answered: (UpdateResultRow | undefined)[];
  readonly parallel: boolean;
  readonly firedMs: number;
  readonly local: UpdateResultRow | undefined;
  readonly attempts: number;
  readonly railDone: boolean;
  readonly railOutcome: string | null;
  readonly elapsedMs: number;
  readonly budgetMs: number;
  readonly nodeBudgetMs: number;
}

async function walk(ctx: SimWorldScenarioContext): Promise<WaveEvidence> {
  const graph = readGraphFile(join(ROOT, 'graphs/triggers/els-update-all.yaml')) as Graph;
  const recipes = parse(readFileSync(join(ROOT, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { timeout_ms?: number }>;
  const nodeBudgetMs = recipes['els-update-all-remote']?.timeout_ms ?? 0;
  // ELS-UPDATE-ALL-HONEST-RC (bc9e507): one SSH request handles one seat — a silent host's step stops at the seat budget and is carried (waiting), never failed.
  const budgetMs = loadUpdateAllPolicy().remoteSeatTimeoutMs;
  const { policy } = loadIncidentPolicy();
  if (!policy) throw new Error('incident policy unavailable');
  const io: IncidentIo = { stateRoot: ctx.universeRoot, policy, notify: () => {} };
  const railPolicy = loadRailPolicy().policy;
  if (!railPolicy) throw new Error('rail policy unavailable');
  let elapsedMs = 0;
  const now = () => new Date(ctx.seed + elapsedMs);
  const localHost = `local-${ctx.seed}`;
  let railId = '';
  const rail: RailPort = {
    open: (actor, target) => {
      const opened = openRequest({ stateRoot: ctx.universeRoot, policy: railPolicy, host: localHost },
        { kind: 'update-all', door: 'graph els-update-all', target, actor: actor ? { actor: actor.actor, basis: actor.basis } : null, why: null, approval: null },
        now());
      if (!opened.ok) throw new Error(opened.reason);
      railId = opened.id;
      return { ok: true, id: opened.id };
    },
    close: (id, actor, result) => {
      closeRequest({ stateRoot: ctx.universeRoot, policy: railPolicy, host: localHost },
        { id, kind: 'update-all', door: 'graph els-update-all', actor },
        { rc: result.rc, outcome: result.outcome, detail: result.detail, target: result.target }, now());
    },
  };
  const local: UpdatePane = { address: `${localHost}:w/t/UX`, host: localHost, reach: 'local', seat: 'UX', state: 'idle', cwd: '/seats/UX', pid: 20, kind: 'eln' };
  const remotes: UpdatePane[] = Array.from({ length: 3 }, (_, i) => {
    const host = `remote-${ctx.seed}-${i}`;
    return { address: `${host}:w/t/S`, host, reach: 'up', seat: 'S', state: 'idle', cwd: '/seats/S', pid: 30 + i, kind: 'eln' };
  });
  // Start the silent host first so serial dispatch cannot pass the checkpoint below.
  const silent = remotes[0]!.host;
  const peers = remotes.slice(1);
  let restarted = false;
  let firedMs = 0;
  let parallel = false;
  const attempts = new Map<string, number>();
  const seat = (pid: number, sha: string): UpdateSeatRow => ({
    id: `tui:${pid}`, ownerPid: pid, alive: true, kind: 'tui', seat: 'UX', workdir: '/seats/UX', sessionId: 's-UX',
    startedAt: restarted ? 2 : 1, build: { sha, source: 'installed' },
  });
  const deps: UpdateAllDeps = {
    sender: () => 'OP',
    target: () => ({ desired: DESIRED, installed: DESIRED }),
    list: async () => ({ hosts: [local, ...remotes].map(({ host: name, reach }) => ({ name, reach })), panes: [local, ...remotes] }),
    seats: () => [seat(restarted ? 21 : 20, restarted ? DESIRED : OLD)],
    processTree: () => new Map([[21, 20]]),
    migrate: async () => ({ status: 'success', reason: 'waiting' }),
    sleep: async (ms) => { elapsedMs += ms; restarted = true; },
    now: () => elapsedMs,
    remoteUpdate: async (host, panes) => {
      attempts.set(host.name, (attempts.get(host.name) ?? 0) + 1);
      if (host.name === silent) {
        const sshCommand = join(ctx.universeRoot, 'silent-ssh');
        const knownHostsFile = join(ctx.universeRoot, 'known_hosts');
        writeFileSync(sshCommand, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
        writeFileSync(knownHostsFile, '', { mode: 0o600 });
        return runRemoteUpdate({ name: silent, baseUrl: 'http://127.0.0.1:1',
          update: { sshTarget: 'u@127.0.0.1', knownHostsFile, catchUpSeat: 'TC' } },
          panes, DESIRED, undefined, 'OP', { sshCommand,
            // Advance by the delay actually requested by SSH, after both peers have had a turn.
            schedule: (fire, ms) => setTimeout(() => {
              const pending = fileWaveIo(ctx.universeRoot).read();
              parallel = peers.every(p => pending?.remote[p.host]?.result === 'updated');
              firedMs = ms;
              elapsedMs += ms;
              fire();
            }, 0),
          });
      }
      return { result: 'updated', detail: 'caught up', requested: 1, panes: panes.map(pane => ({ tab: pane.address, seat: pane.seat ?? '', result: 'updated' as const, detail: 'ok' })) };
    },
  };
  const trail: string[] = [];
  let node = graph.entry_node;
  while (!graph.terminal_nodes.includes(node)) {
    const result = await runUpdateAllStep(node as UpdateAllStep, {
      wave: fileWaveIo(ctx.universeRoot), now, runId: 'rail-update-all-timeout',
      input: { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, liveActor: () => null, rail,
      deps: () => deps,
      incidents: { raise: (input, now) => raise(io, input, now), resolve: (key, meta, now) => resolveIncident(io, key, meta, now),
        listOpenKeys: () => readIncidents(io).filter(row => row.state !== 'resolved').map(row => row.key) },
      sliceMs: 5_000,
    });
    trail.push(`${node}:${result.outcome}`);
    const next = graph.edges.find(edge => edge.from === node)?.map[result.outcome];
    if (!next) throw new Error(`missing edge after ${trail.at(-1)}`);
    node = next;
  }
  trail.push(node);
  const wave = fileWaveIo(ctx.universeRoot).read();
  const rows = wave?.rows ?? [];
  const railRows = readRailRows(ctx.universeRoot);
  const projected = projectRail(railRows);
  const closed = projected.entries.find(entry => entry.id === railId && entry.outcome !== 'open');
  const resultRow = railRows.find(row => row.id === railId && row.phase === 'result');
  return {
    trail, silent: rows.find(row => row.tab === `${silent}:*`), parallel, firedMs,
    answered: peers.flatMap(p => [`${p.host}:*`, p.address].map(tab => rows.find(row => row.tab === tab))),
    local: rows.find(row => row.tab === local.address), attempts: attempts.get(silent) ?? 0,
    railDone: resultRow?.outcome === 'done', railOutcome: closed?.outcome ?? null,
    elapsedMs: resultRow ? Date.parse(resultRow.at) - ctx.seed : -1, budgetMs, nodeBudgetMs,
  };
}

function prove(evidence: WaveEvidence): SimWorldScenarioOutcome {
  const reached = evidence.trail.includes('report:waiting') && evidence.trail.at(-1) === 'done';
  const ok = reached
    && evidence.silent?.result === 'waiting'
    && evidence.silent.detail.includes(`remote seat step timed out after ${evidence.budgetMs / 1000}s`)
    && evidence.parallel && evidence.answered.every(row => row?.result === 'updated')
    && evidence.firedMs === evidence.budgetMs && evidence.elapsedMs >= evidence.firedMs
    && evidence.local?.result === 'updated'
    && evidence.attempts === 1
    && evidence.railDone
    && evidence.railOutcome === 'ok'
    && evidence.budgetMs <= loadUpdateAllPolicy().remoteUpdateTimeoutMs && evidence.budgetMs <= evidence.nodeBudgetMs
    && evidence.nodeBudgetMs <= RAIL_NODE_BUDGET_MS
    && evidence.elapsedMs < evidence.nodeBudgetMs;
  return ok ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: ID, title: 'A silent remote host stops at the policy seat-step budget (carried, waiting) and the wave still records rail.done', async run(ctx) {
    const evidence = await walk(ctx);
    ctx.recorder.event('rail-update-all-timeout', { ...evidence, silent: evidence.silent?.result ?? null });
    return prove(evidence);
  } },
  { id: `${ID}-EDGES`, title: 'The remote node carries the silent host once and migrate still moves the local seat', async run(ctx) {
    const evidence = await walk(ctx);
    const ok = evidence.trail.includes('remote:ok') && evidence.trail.includes('migrate:ok')
      && evidence.silent?.result === 'waiting' && evidence.attempts === 1 && evidence.local?.result === 'updated';
    ctx.recorder.event('rail-update-all-timeout-edges', { trail: evidence.trail.join(','), attempts: evidence.attempts });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
  } },
  { id: `${ID}-EVENT`, title: 'The rail ledger result row is done even though one remote host stayed silent', async run(ctx) {
    const evidence = await walk(ctx);
    const ok = evidence.railDone && evidence.railOutcome === 'ok' && evidence.trail.includes('report:waiting');
    ctx.recorder.event('rail-update-all-timeout-event', { railDone: evidence.railDone, railOutcome: evidence.railOutcome });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
  } },
];
