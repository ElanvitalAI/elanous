import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { renderUpdateAllWave, runUpdateAllStep, type StepResult, type UpdateAllGraphPorts, type UpdateAllStep } from '../../../els/update-all-graph.js';
import { fileWaveIo } from '../../../els/update-all-wave.js';
import { loadOpsWorkPolicy, readOpsHeader } from '../../../kit/ops-work/index.js';
import { runOpsStep } from '../../../kit/ops-work/step.js';
import type { SimWorldScenario } from '../types.js';

interface GraphShape {
  graph_id: string;
  entry_node: string;
  terminal_nodes: string[];
  nodes: { node_id: string; input?: Record<string, unknown> }[];
  edges: { from: string; map: Record<string, string> }[];
}

const repo = join(import.meta.dir, '../../../..');
const graph = (path: string) => parse(readFileSync(join(repo, path), 'utf8')) as Record<string, unknown> & GraphShape;
const next = (doc: GraphShape, node: string, outcome: string) => {
  const target = doc.edges.find(edge => edge.from === node)?.map[outcome];
  if (!target) throw new Error(`No edge for ${node}:${outcome}`);
  return target;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UPDATE-ALL-BUSY-NOT-FAIL',
  title: 'Carried update waves stay out of rail failure alerts',
  async run(ctx) {
    const update = graph('graphs/triggers/els-update-all.yaml');
    const rail = graph('graphs/ops/rail.yaml');
    const header = readOpsHeader(rail).header;
    if (!header) throw new Error('Rail policy header missing');
    const railActor = header.owner;
    const policy = loadOpsWorkPolicy();
    const sender = 'OP';
    const seat = 'MK';
    const host = 'sim-local';
    const desired = 'a'.repeat(40);
    const old = 'b'.repeat(40);
    const cwd = join(ctx.universeRoot, 'seat');
    const wave = fileWaveIo(ctx.universeRoot);
    let clock = Date.parse('2026-12-06T11:16:00Z');
    let busy = true;
    let installFails = false;
    let requests = 0;
    const alerts: string[] = [];
    const now = () => new Date(clock);
    const ports: UpdateAllGraphPorts = {
      wave, now, runId: 'initial', input: { launch: 'cli', actor: sender, sender, expectedDesired: desired },
      liveActor: () => null,
      rail: { open: () => ({ ok: true, id: 'sim-request' }), close: () => {} },
      incidents: null,
      sliceMs: 5000,
      deps: (getSender, options) => ({
        sender: getSender,
        target: () => ({ desired, installed: desired }),
        prepare: async () => {
          if (installFails) throw new Error('simulated install failure');
          options.onInstall('updated');
        },
        list: async () => ({
          hosts: [{ name: host, reach: 'local' }],
          panes: [{ address: `${host}:w/t/${seat}`, host, reach: 'local', seat, state: busy ? 'busy' : 'idle', cwd, pid: 10, kind: 'eln' }],
        }),
        seats: () => [{
          id: busy ? 'tui:10' : 'tui:11', ownerPid: busy ? 10 : 11, alive: true, kind: 'tui', seat, workdir: cwd,
          sessionId: busy ? 'old-session' : 'new-session', startedAt: busy ? 1 : 2, busy,
          build: { sha: busy ? old : desired, source: 'installed' },
        }],
        processTree: () => new Map([[11, 10]]),
        migrate: async () => { requests++; return { status: 'success', reason: 'waiting' }; },
        now: () => clock,
        sleep: async ms => { clock += ms; },
      }),
    };
    async function runWave(p: UpdateAllGraphPorts): Promise<StepResult> {
      let node = update.entry_node;
      const actor = await runUpdateAllStep(node as UpdateAllStep, p);
      node = next(update, node, actor.outcome);
      while (!update.terminal_nodes.includes(node)) {
        const result = await runUpdateAllStep(node as UpdateAllStep, p);
        node = next(update, node, result.outcome);
      }
      return actor;
    }
    async function railUpdate(runId: string, output: ReturnType<typeof renderUpdateAllWave>) {
      const runNode = (nodeId: string) => runOpsStep({
        graphId: rail.graph_id, runId, nodeId, input: {}, nodeInput: rail.nodes.find(n => n.node_id === nodeId)?.input ?? {},
      }, rail, {
        policy, header, now, env: { NODE_ENV: 'test', ELANOUS_ACTOR: railActor },
        vars: { stateRoot: ctx.universeRoot, seatState: ctx.universeRoot, runtime: repo },
        shell: async () => ({ ...output, timedOut: false }),
        raise: incident => { alerts.push(`[RAIL FAIL] ${incident.key}`); return 'opened'; },
      });
      const result = await runNode('update-all');
      const edge = next(rail, 'update-all', result.outcome);
      if (edge === 'incident') await runNode(edge);
      return edge;
    }

    for (let tick = 1; tick <= 10; ++tick) {
      busy = tick < 10;
      const runId = `tick-${tick}`;
      const actor = await runWave({ ...ports, runId, input: tick === 1 ? ports.input : { launch: 'tick' } });
      const receipt = wave.read();
      const output = renderUpdateAllWave(receipt, actor, cwd);
      const edge = await railUpdate(runId, output);
      const carried = Object.keys(receipt?.waits ?? {});
      ctx.recorder.event('rail.tick', { tick, rc: output.rc, carried, edge });
      const carryLine = output.stdout.includes('Carried to the next tick: 1 seat(s) at their turn boundary (MK)');
      if (output.rc !== 0 || receipt?.rc !== 0 || edge !== 'els-restart' || carryLine !== busy
        || JSON.stringify(carried) !== (busy ? '["MK"]' : '[]')) {
        return { ok: false, diff: `tick ${tick}: rc=${output.rc}, wave rc=${receipt?.rc}, carried=${carried}, rail edge=${edge}` };
      }
      if (tick === 9) {
        // Replay a receipt persisted by a version that recorded a carry as rc 1.
        const earlier = { ...receipt, rc: 1 };
        wave.write(earlier);
        const replay = renderUpdateAllWave(wave.read(), actor, cwd);
        const replayEdge = await railUpdate('earlier-receipt', replay);
        if (replay.rc !== 0 || replayEdge !== 'els-restart') return { ok: false, diff: `earlier receipt: rc=${replay.rc}, edge=${replayEdge}` };

        installFails = true;
        const failedActor = await runWave({ ...ports, runId: 'install-failure' });
        const failed = renderUpdateAllWave(wave.read(), failedActor, cwd);
        if (failed.rc !== 1 || !failed.stdout.includes('simulated install failure')
          || !failed.stdout.includes('Carried to the next tick:')) return { ok: false, diff: 'Install failure with a carry must report rc 1 and both reasons' };
        installFails = false;

        wave.write({ ...earlier, lock: { runId: 'active-run', at: now().toISOString() } });
        const other = await runWave({ ...ports, runId: 'overlap' });
        const overlap = renderUpdateAllWave(wave.read(), other, cwd);
        if (other.outcome !== 'busy' || overlap.rc !== 75 || wave.read()?.lock?.runId !== 'active-run'
          || !overlap.stderr.includes('another update-all run holds the wave')) return { ok: false, diff: 'Concurrent run lost its busy refusal or lock' };
        wave.write(earlier);
      }
      clock += 120_000;
    }

    const missing = renderUpdateAllWave(fileWaveIo(join(ctx.universeRoot, 'empty')).read(), null, cwd);
    if (missing.rc !== 1 || missing.stderr !== 'els update-all: graph produced no wave ledger\n') {
      return { ok: false, diff: 'Missing wave must fail closed with rc 1' };
    }
    ctx.recorder.event('rail.summary', { alerts, requests, carried: Object.keys(wave.read()?.waits ?? {}) });
    if (alerts.length !== 0 || requests !== 1) return { ok: false, diff: `Expected 0 rail alerts and 1 migrate request, got ${alerts.length} and ${requests}` };
    return { ok: true };
  },
}];
