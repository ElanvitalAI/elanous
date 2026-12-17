// RAIL-UPDATE-ALL-TIMEOUT — a remote host that never answers must not hold the update-all rail past its node budget.
// The scene walks the real graphs/triggers/els-update-all.yaml edges through runUpdateAllStep and closes the real
// rail ledger (stage-ledger/rail.jsonl). One host answers; one stays silent until the policy SSH budget fires.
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
  readonly answered: UpdateResultRow | undefined;
  readonly local: UpdateResultRow | undefined;
  readonly attempts: number;
  readonly railDone: boolean;
  readonly railOutcome: string | null;
  readonly elapsedMs: number;
  readonly budgetMs: number;
  readonly nodeBudgetMs: number;
}

async function walk(ctx: SimWorldScenarioContext): Promise<WaveEvidence> {
  const graph = parse(readFileSync(join(ROOT, 'graphs/triggers/els-update-all.yaml'), 'utf8')) as Graph;
  const recipes = parse(readFileSync(join(ROOT, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { timeout_ms?: number }>;
  const nodeBudgetMs = recipes['els-update-all-remote']?.timeout_ms ?? 0;
  const budgetMs = loadUpdateAllPolicy().remoteUpdateTimeoutMs;
  const { policy } = loadIncidentPolicy();
  if (!policy) throw new Error('incident policy unavailable');
  const io: IncidentIo = { stateRoot: ctx.universeRoot, policy, notify: () => {} };
  const railPolicy = loadRailPolicy().policy;
  if (!railPolicy) throw new Error('rail policy unavailable');
  let railId = '';
  const rail: RailPort = {
    open: (actor, target) => {
      const opened = openRequest({ stateRoot: ctx.universeRoot, policy: railPolicy, host: 'simhost' },
        { kind: 'update-all', door: 'graph els-update-all', target, actor: actor ? { actor: actor.actor, basis: actor.basis } : null, why: null, approval: null },
        new Date(ctx.seed));
      if (!opened.ok) throw new Error(opened.reason);
      railId = opened.id;
      return { ok: true, id: opened.id };
    },
    close: (id, actor, result) => {
      closeRequest({ stateRoot: ctx.universeRoot, policy: railPolicy, host: 'simhost' },
        { id, kind: 'update-all', door: 'graph els-update-all', actor },
        { rc: result.rc, outcome: result.outcome, detail: result.detail, target: result.target }, new Date(ctx.seed));
    },
  };
  const local: UpdatePane = { address: 'simhost:w/t/UX', host: 'simhost', reach: 'local', seat: 'UX', state: 'idle', cwd: '/seats/UX', pid: 20, kind: 'eln' };
  const answeredPane: UpdatePane = { address: 'minih:w/t/S', host: 'minih', reach: 'up', seat: 'S', state: 'idle', cwd: '/seats/S', pid: 30, kind: 'eln' };
  const silentPane: UpdatePane = { address: 'silent:w/t/S', host: 'silent', reach: 'up', seat: 'S', state: 'idle', cwd: '/seats/S', pid: 40, kind: 'eln' };
  let restarted = false;
  let elapsedMs = 0;
  const attempts = new Map<string, number>();
  const seat = (pid: number, sha: string): UpdateSeatRow => ({
    id: `tui:${pid}`, ownerPid: pid, alive: true, kind: 'tui', seat: 'UX', workdir: '/seats/UX', sessionId: 's-UX',
    startedAt: restarted ? 2 : 1, build: { sha, source: 'installed' },
  });
  const deps: UpdateAllDeps = {
    sender: () => 'OP',
    target: () => ({ desired: DESIRED, installed: DESIRED }),
    list: async () => ({ hosts: [{ name: 'simhost', reach: 'local' }, { name: 'minih', reach: 'up' }, { name: 'silent', reach: 'up' }], panes: [local, answeredPane, silentPane] }),
    seats: () => [seat(restarted ? 21 : 20, restarted ? DESIRED : OLD)],
    processTree: () => new Map([[21, 20]]),
    migrate: async () => ({ status: 'success', reason: 'waiting' }),
    sleep: async (ms) => { elapsedMs += ms; restarted = true; },
    now: () => elapsedMs,
    remoteUpdate: async (host, panes) => {
      attempts.set(host.name, (attempts.get(host.name) ?? 0) + 1);
      if (host.name === 'silent') {
        const sshCommand = join(ctx.universeRoot, 'silent-ssh');
        const knownHostsFile = join(ctx.universeRoot, 'known_hosts');
        writeFileSync(sshCommand, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
        writeFileSync(knownHostsFile, '');
        // Exercise the real child timeout at a shortened deadline, charging the full policy budget to the wave clock.
        elapsedMs += budgetMs;
        return runRemoteUpdate({ name: 'silent', baseUrl: 'http://127.0.0.1:1',
          update: { sshTarget: 'u@127.0.0.1', knownHostsFile, catchUpSeat: 'TC' } },
          panes, DESIRED, undefined, 'OP', { timeoutMs: 100, sshCommand });
      }
      return { result: 'updated', detail: 'caught up', requested: 1, panes: panes.map(pane => ({ tab: pane.address, seat: pane.seat ?? '', result: 'updated' as const, detail: 'ok' })) };
    },
  };
  const trail: string[] = [];
  let node = graph.entry_node;
  while (!graph.terminal_nodes.includes(node)) {
    const result = await runUpdateAllStep(node as UpdateAllStep, {
      wave: fileWaveIo(ctx.universeRoot), now: () => new Date(ctx.seed), runId: 'rail-update-all-timeout',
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
    trail, silent: rows.find(row => row.tab === 'silent:*'), answered: rows.find(row => row.tab === 'minih:*'),
    local: rows.find(row => row.tab === local.address), attempts: attempts.get('silent') ?? 0,
    railDone: resultRow?.phase === 'result' && resultRow.outcome === 'lost', railOutcome: closed?.outcome ?? null,
    elapsedMs, budgetMs, nodeBudgetMs,
  };
}

function prove(evidence: WaveEvidence): SimWorldScenarioOutcome {
  const reached = evidence.trail.includes('report:fail') && evidence.trail.at(-1) === 'failed';
  const ok = reached
    && evidence.silent?.result === 'failed' && evidence.silent.cause === 'remote-failed'
    && evidence.silent.detail.includes('silent: remote update timed out')
    && evidence.answered?.result === 'updated'
    && evidence.local?.result === 'updated'
    && evidence.attempts === 1
    && evidence.railDone
    && evidence.railOutcome === 'failed'
    && evidence.budgetMs === 480_000 && evidence.budgetMs <= evidence.nodeBudgetMs
    && evidence.nodeBudgetMs <= RAIL_NODE_BUDGET_MS
    && evidence.elapsedMs <= RAIL_NODE_BUDGET_MS;
  return ok ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: ID, title: 'A silent remote host fails at the policy SSH budget and the wave still records rail.done', async run(ctx) {
    const evidence = await walk(ctx);
    ctx.recorder.event('rail-update-all-timeout', { ...evidence, silent: evidence.silent?.result ?? null });
    return prove(evidence);
  } },
  { id: `${ID}-EDGES`, title: 'The remote node fails the silent host once and migrate still moves the local seat', async run(ctx) {
    const evidence = await walk(ctx);
    const ok = evidence.trail.includes('remote:ok') && evidence.trail.includes('migrate:ok')
      && evidence.silent?.cause === 'remote-failed' && evidence.attempts === 1 && evidence.local?.result === 'updated';
    ctx.recorder.event('rail-update-all-timeout-edges', { trail: evidence.trail.join(','), attempts: evidence.attempts });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
  } },
  { id: `${ID}-EVENT`, title: 'The rail ledger result row is done even though one remote host stayed silent', async run(ctx) {
    const evidence = await walk(ctx);
    const ok = evidence.railDone && evidence.railOutcome === 'failed' && evidence.trail.includes('report:fail');
    ctx.recorder.event('rail-update-all-timeout-event', { railDone: evidence.railDone, railOutcome: evidence.railOutcome });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
  } },
];
