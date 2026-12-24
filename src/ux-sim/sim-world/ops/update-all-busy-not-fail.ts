import { existsSync, readFileSync } from 'node:fs';
import { liveRailIo } from '../../../kit/stage-ledger/rail-live.js';
import { openRequest } from '../../../kit/stage-ledger/rail.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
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
    let railDetail = '';
    const now = () => new Date(clock);
    const ports: UpdateAllGraphPorts = {
      wave, now, runId: 'initial', input: { launch: 'cli', actor: sender, sender, expectedDesired: desired },
      liveActor: () => null,
      rail: { open: () => ({ ok: true, id: 'sim-request' }), close: (_id, _actor, result) => { railDetail = result.detail; } },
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

    // U1: the actual CLI, not the injected rail shell, encounters another run's live lock.
    const cliRoot = join(ctx.universeRoot, 'cli-home');
    const cliWave = fileWaveIo(cliRoot);
    const { io: actualRail, errors: railErrors } = liveRailIo({ stateRoot: cliRoot, host: 'sim-local' });
    if (!actualRail) return { ok: false, diff: `Rail policy expected available, observed errors ${JSON.stringify(railErrors)}.` };
    const first = await runUpdateAllStep('actor', { ...ports, wave: cliWave, runId: 'first-live-run', now: () => new Date(),
      rail: { open: (actor, target) => openRequest(actualRail, { kind: 'update-all', door: 'els update-all', actor, target }), close: () => {} } });
    if (first.outcome !== 'ok') return { ok: false, diff: `First wave expected actor ok, observed ${first.outcome}: ${first.detail}.` };
    const fixture = cliWave.read();
    if (!fixture) return { ok: false, diff: 'First wave expected a ledger, observed none.' };
    cliWave.write({ ...fixture, rows: [{ tab: 'local:w/t/WAIT', seat: 'WAIT', result: 'waiting', detail: 'turn boundary' }] });
    cliWave.enqueue('OP', desired);
    const protectedFiles = ['els/update-all/wave.json', 'els/update-all/pending.json', 'els/update-all/history.jsonl', 'stage-ledger/rail.jsonl'];
    const snapshot = () => protectedFiles.map(path => existsSync(join(cliRoot, path)) ? readFileSync(join(cliRoot, path), 'utf8') : null);
    const before = snapshot();
    // An explicit tree bin bypasses the optional read gate: this scene must exercise the shipped CLI process.
    const child = spawnElanousSync(['side', 'update-all'], {
      bin: join(repo, 'bin/elanous.mjs'), stateDir: cliRoot, cwd: cliRoot, encoding: 'utf8', timeout: 45000,
      env: { ...process.env, HOME: cliRoot, ELANOUS_HOME: cliRoot, ELANOUS_STATE_DIR: cliRoot,
        ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: cliRoot, ELANOUS_SKIP_LOGIN_ENV: '1' },
    });
    if (child.status !== 75 || !child.stderr.includes('another update-all run holds the wave')) {
      return { ok: false, diff: `Held CLI expected rc 75 and an in-progress refusal, observed rc ${child.status} and stderr ${JSON.stringify(child.stderr)}.` };
    }
    const expectedBusySummary = 'busy 1 · updated 0 · carried 1 · skipped 0 · failed 0';
    if (!child.stderr.includes(expectedBusySummary)) {
      return { ok: false, diff: `Held CLI summary expected ${JSON.stringify(expectedBusySummary)}, observed stderr ${JSON.stringify(child.stderr)}.` };
    }
    const after = snapshot();
    if (JSON.stringify(after) !== JSON.stringify(before)) {
      const changed = protectedFiles.filter((_path, index) => before[index] !== after[index]);
      return { ok: false, diff: `The first wave's files expected unchanged, observed changes in ${changed.join(', ')}.\n${JSON.stringify({ before, after })}` };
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
        return { ok: false, diff: `Tick ${tick} expected rc 0, wave rc 0, edge els-restart and carried ${busy ? 'MK' : 'none'}, observed rc ${output.rc}, wave rc ${receipt?.rc}, edge ${edge}, carried ${carried.join(',') || 'none'}, carry line ${carryLine}.` };
      }
      if (tick === 1 && receipt) {
        const expectedWaiting = 'updated 0 · carried 1 · skipped 0';
        if (!railDetail.startsWith(expectedWaiting + ' · ') || railDetail.includes(' · failed ')) {
          return { ok: false, diff: `Waiting rail summary expected ${JSON.stringify(expectedWaiting)} with no failed count, observed ${JSON.stringify(railDetail)}.` };
        }
        // E1: two waiting rows (only one represented in waits), one completed and one failed.
        const mixedIo = fileWaveIo(join(ctx.universeRoot, 'mixed'));
        mixedIo.write({ ...receipt, actor: 'OP', railRequestId: 'mixed-request', lock: { runId: 'mixed', at: now().toISOString() },
          rows: [
            { tab: 'local:w/t/DONE', seat: 'DONE', result: 'updated', detail: '' },
            { tab: 'local:w/t/WAIT', seat: 'WAIT', result: 'waiting', detail: 'turn boundary' },
            { tab: 'local:w/t/WAIT2', seat: 'WAIT2', result: 'waiting', detail: 'turn boundary' },
            { tab: 'local:w/t/FAIL', seat: 'FAIL', result: 'failed', detail: 'disk full' },
          ] });
        let detail = '';
        const result = await runUpdateAllStep('report', { ...ports, wave: mixedIo, runId: 'mixed',
          rail: { open: ports.rail.open, close: (_id, _actor, r) => { detail = r.detail; } } });
        const expected = 'updated 1 · carried 2 · skipped 0 · failed 1';
        if (!detail.startsWith(expected + ' · ') || result.outcome !== 'fail') {
          return { ok: false, diff: `Mixed rail summary expected ${JSON.stringify(expected)} and fail, observed ${JSON.stringify(detail)} and ${result.outcome}.` };
        }
      }
      if (tick === 9) {
        // Replay a receipt persisted by a version that recorded a carry as rc 1.
        const earlier = { ...receipt, rc: 1 };
        wave.write(earlier);
        const replay = renderUpdateAllWave(wave.read(), actor, cwd);
        const replayEdge = await railUpdate('earlier-receipt', replay);
        if (replay.rc !== 0 || replayEdge !== 'els-restart') return { ok: false, diff: `Earlier receipt expected rc 0 and edge els-restart, observed rc ${replay.rc} and edge ${replayEdge}.` };

        installFails = true;
        const failedActor = await runWave({ ...ports, runId: 'install-failure' });
        const failed = renderUpdateAllWave(wave.read(), failedActor, cwd);
        if (failed.rc !== 1 || !failed.stdout.includes('simulated install failure')
          || !failed.stdout.includes('Carried to the next tick:')) return { ok: false, diff: `Install failure with a carry expected rc 1 and both reasons, observed rc ${failed.rc} and stdout ${JSON.stringify(failed.stdout)}.` };
        installFails = false;

        wave.write({ ...earlier, lock: { runId: 'active-run', at: now().toISOString() } });
        const other = await runWave({ ...ports, runId: 'overlap' });
        const overlap = renderUpdateAllWave(wave.read(), other, cwd);
        if (other.outcome !== 'busy' || overlap.rc !== 75 || wave.read()?.lock?.runId !== 'active-run'
          || !overlap.stderr.includes('another update-all run holds the wave')) return { ok: false, diff: `Concurrent run expected busy, rc 75, active-run lock and refusal, observed ${other.outcome}, rc ${overlap.rc}, lock ${wave.read()?.lock?.runId} and stderr ${JSON.stringify(overlap.stderr)}.` };
        wave.write(earlier);
      }
      clock += 120_000;
    }

    const missing = renderUpdateAllWave(fileWaveIo(join(ctx.universeRoot, 'empty')).read(), null, cwd);
    if (missing.rc !== 1 || missing.stderr !== 'els update-all: graph produced no wave ledger\n') {
      return { ok: false, diff: `Missing wave expected rc 1 and no-ledger error, observed rc ${missing.rc} and stderr ${JSON.stringify(missing.stderr)}.` };
    }
    ctx.recorder.event('rail.summary', { alerts, requests, carried: Object.keys(wave.read()?.waits ?? {}) });
    if (alerts.length !== 0 || requests !== 1) return { ok: false, diff: `Expected 0 rail alerts and 1 migrate request, got ${alerts.length} and ${requests}` };
    return { ok: true };
  },
}];
