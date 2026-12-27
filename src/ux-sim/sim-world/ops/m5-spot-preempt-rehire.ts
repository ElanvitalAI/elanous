// Both guardian and conductor walk their shipped graphs, with cloud and machine boundaries simulated.
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { spotWatchStep } from '../../../res-graphs/spot-workers.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { readLedger, walkConductorGraph } from '../../../kit/fleet-conductor/graph-nodes.js';
import { readGoingAwayFacts } from '../../../worker/fleet-pool-live.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldScenarios as recoveryScenarios } from '../supervisors/goal-m5-spot-preempt-rehire-proof.js';
import type { SimWorldScenario } from '../types.js';

async function event(root: string, repeat: boolean, goal: boolean) {
  const w = spotWorld(root, { now: new Date(), gateMinutes: 5, stageSlots: () => ({ stages: { pregate: { queueDepth: 1, localRoom: 0 } } }) });
  const oldActuator = process.env.ELANOUS_SPOT_ACTUATOR;
  const actuator = join(root, 'fake-spot-actuator');
  const noticeFile = join(root, 'notice.json');
  const callsFile = join(root, 'notice-calls');
  try {
    w.setPressure(false);
    await w.walk('guardian-spot-workers');
    const old = w.fleet().workers[0]!;
    const r = goal ? rig(join(root, 'conductor'), 'REHIRE-CELL', () => true) : null;
    if (r) {
      const ledgerPath = join(r.dir, 'ledger.json');
      const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
      const g = ledger.goals['REHIRE-CELL'];
      g.contract = simCellContract('REHIRE-CELL');
      g.goal += `\n\n${contractDocumentBlock(g.contract)}\n`;
      g.at = w.now.toISOString();
      g.progressAt = g.at;
      writeFileSync(ledgerPath, JSON.stringify(ledger));
      r.hosts = [old.host];
      const initialWalk = await walkConductorGraph(r.d(w.now));
      if (r.launches.length !== 1 || r.launches[0]?.host !== old.host || r.launches[0]?.goals[0]?.id !== 'REHIRE-CELL')
        throw Error(`initial goal placement expected once on ${old.host}, observed ${JSON.stringify(r.launches)}; graph ${JSON.stringify(initialWalk)}`);
      r.away = (host, now) => readGoingAwayFacts(join(w.root, w.deps().policy.goingAway.dir), now.getTime()).has(host);
    }
    w.load[old.host] = 6;
    const source = old.provider === 'aws' ? 'aws-instance-action' : 'gcp-metadata';
    w.notices[old.host] = JSON.stringify({ schema: 1, host: old.host, provider: old.provider, reason: 'spot-preempt', source, noticeAt: w.now.toISOString(), goneBy: new Date(+w.now + 120_000).toISOString() });
    writeFileSync(noticeFile, w.notices[old.host]!);
    writeFileSync(callsFile, '');
    writeFileSync(actuator, `#!/usr/bin/env node\nconst fs = require('node:fs');\nconst [step, host] = process.argv.slice(2);\nif (step === 'notice') { fs.appendFileSync(${JSON.stringify(callsFile)}, host + '\\n'); console.log(fs.readFileSync(${JSON.stringify(noticeFile)}, 'utf8')); }\nelse if (step === 'list') console.log(JSON.stringify({instances:[{host:${JSON.stringify(old.host)},state:'running'}]}));\nelse console.log(JSON.stringify({state:'running'}));\n`, { mode: 0o755 });
    process.env.ELANOUS_SPOT_ACTUATOR = actuator;
    const watch = spotWatchStep('watch', w.deps().policy);
    const input = { vars: { stateRoot: root, seatState: join(root, 'seat') } };
    const graph = readGraphFile(join(import.meta.dir, '../../../../graphs/triggers/guardian-spot-watch.yaml')) as { graph_id: string; entry_node: string };
    const call = () => watch({ graphId: graph.graph_id, runId: 'sim', nodeId: graph.entry_node, input, outputs: {} });
    await call();
    if (repeat) {
      await call();
      const reads = readFileSync(callsFile, 'utf8').trim().split('\n').filter(x => x === old.host).length;
      if (reads !== 2) throw Error(`same notice expected 2 cloud-port reads for ${old.host}, observed ${reads}`);
    }
    if (r) { r.hosts = []; r.silent.add(old.host); await walkConductorGraph(r.d(w.now)); }
    w.tick(3); w.setPressure(false);
    await w.walk('guardian-spot-workers');
    await w.walk('guardian-spot-workers');
    const replacements = w.fleet().workers.filter(x => x.state === 'ready' && x.host !== old.host && x.instanceId !== old.instanceId);
    if (r && replacements.length === 1) {
      r.hosts = [replacements[0]!.host];
      await walkConductorGraph(r.d(w.now));
      await walkConductorGraph(r.d(w.now));
    }
    if (repeat) {
      if (replacements[0]) w.load[replacements[0].host] = 6;
      w.tick(65); w.setPressure(false);
      await call();
      await w.walk('guardian-spot-workers');
      await w.walk('guardian-spot-workers');
    }
    return {
      ready: replacements.length,
      purchases: w.calls.filter(x => x.startsWith('launch:')).length,
      stops: w.meter.filter(x => x.action === 'stop' && x.host === old.host && x.instanceId === old.instanceId).length,
      goal: r ? { launches: r.launches.filter(x => x.host === replacements[0]?.host && x.goals.some(g => g.id === 'REHIRE-CELL')).length, host: readLedger(r.d(w.now)).goals['REHIRE-CELL']?.host ?? null, expectedHost: replacements[0]?.host ?? null, initial: r.launches.length } : null,
    };
  } finally {
    if (oldActuator === undefined) delete process.env.ELANOUS_SPOT_ACTUATOR; else process.env.ELANOUS_SPOT_ACTUATOR = oldActuator;
    w.restoreEnv();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-SPOT-PREEMPT-REHIRE',
  title: 'A reclaimed spot is replaced once, its work continues and its meter stops',
  async run(ctx) {
    const cases = [
      { part: 'C1.1', event: () => event(join(ctx.universeRoot, 'c1'), false, false), expect: (v: Awaited<ReturnType<typeof event>>) => [v.ready, v.purchases], want: [1, 2] },
      { part: 'E1.1', event: () => event(join(ctx.universeRoot, 'e1'), true, false), expect: (v: Awaited<ReturnType<typeof event>>) => [v.ready, v.purchases - 1], want: [1, 1] },
      { part: 'U1.1', event: () => event(join(ctx.universeRoot, 'u1-goal'), false, true), expect: (v: Awaited<ReturnType<typeof event>>) => [v.ready, v.goal?.launches, v.goal?.host === v.goal?.expectedHost, v.goal?.initial], want: [1, 1, true, 2] },
      { part: 'U1.2', event: () => event(join(ctx.universeRoot, 'u1-meter'), false, false), expect: (v: Awaited<ReturnType<typeof event>>) => v.stops, want: 1 },
    ];
    const failures: string[] = [];
    for (const row of cases) {
      try {
        const result = await row.event(), observed = row.expect(result);
        if (JSON.stringify(observed) !== JSON.stringify(row.want)) failures.push(`${row.part} expected ${JSON.stringify(row.want)}, observed ${JSON.stringify(observed)}`);
      } catch (e) { failures.push(`${row.part} expected event to complete, observed ${e instanceof Error ? e.message : String(e)}`); }
    }
    const recovery = recoveryScenarios.find(s => s.id === 'GOAL-M5-SPOT-PREEMPT-REHIRE-PROOF')!;
    try {
      const result = await recovery.run(ctx);
      if (!result.ok) failures.push(`existing recovery proof: ${result.diff ?? result.reason ?? 'failed'}`);
      ctx.recorder.event('spot-preemption-recovery', { ok: result.ok });
    } catch (e) { failures.push(`existing recovery proof: ${String(e)}`); }
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
