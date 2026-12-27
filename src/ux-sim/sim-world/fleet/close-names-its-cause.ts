// CLOSE-NAMES-ITS-CAUSE: exercise the conductor's ledger and autopsy, not a copy of its classifier.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';
import { parseSpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import { ledgerPath, loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodeRoute, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { liveDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLOSE-NAMES-ITS-CAUSE', title: 'Every fleet closure names its cause',
  async run(ctx) {
    const dir = agentHome(ctx.universeRoot, 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const cases = [
      ['split', 'needs-decompose', 'child-needs-decompose'],
      ['main', 'already-on-main', 'already-on-main'],
      ['tool', 'no tool ran', 'relay-no-tool'],
      ['auth', 'brain relay unauthorized', 'brain-relay-unauthorized'],
      ['worktree', 'git status: must be run in a work tree', 'git-worktree'],
      ['message', 'last message file error', 'last-message-file'],
      ['old', 'git status: must be run in a work tree', 'git-worktree'],
      ['unknown', 'unknown\n[last-answer] git status: must be run in a work tree', 'unclassified'],
      ['answer', 'failure without an autopsy class', 'unclassified'],
      ['cut', 'tool limit reached before completion', 'unclassified'],
    ] as const;
    const policy = loadFleetConductorPolicy();
    const goals = Object.fromEntries(cases.map(([id, summary], i) => [id, { id, version: 'test', priority: 'P0', kind: 'implement', world: 'fleet', title: id, done: 'd', route: 'goal', why: '', at: '2026-12-23T00:00:00Z', status: id === 'old' ? 'carded' : 'autopsy', attempts: i < 6 ? policy.placement.retryMax : 0, triedHosts: [], cls: 'unclassified', summary }]));
    Object.assign(goals.answer!, { batch: 'batch-answer', goal: 'Finish the work', host: 'synthetic' });
    Object.assign(goals.old!, { goal: 'Finish the old work', why: 'unclassified' });
    Object.assign(goals.unknown!, { batch: 'batch-silent', goal: 'Finish silent work', host: 'synthetic-a' });
    Object.assign(goals.cut!, { batch: 'batch-cut', goal: 'Continue work', host: 'synthetic-a' });
    const batches = { 'batch-answer': { id: 'batch-answer', host: 'synthetic', at: '2026-12-23T00:00:00Z', finishedAt: '2026-12-23T00:30:00Z', state: 'harvested', goals: ['answer'], account: null,
      outcomes: [{ goal: 'answer', class: 'no-change', reason: 'failure without an autopsy class', cause: 'disk-full', action: 'Free the disk', wallMin: null, peakRssMb: null, body: 'subagent' }] } };
    Object.assign(batches, { 'batch-cut': { id: 'batch-cut', host: 'synthetic-a', state: 'harvested', ship: true, executionPath: 'capsule', goals: ['cut'] } });
    writeFileSync(ledgerPath({ dir }), JSON.stringify({ goals, batches, pregates: {} }));
    const asked: string[] = [];
    const ports = { mail: (id: string) => { asked.push(id); return true; }, hosts: () => ['synthetic-a', 'synthetic-b'],
      fetchCheckpoints: () => ({ ok: true, refs: [{ goal: 'cut', head: 'a'.repeat(40), base: null, reason: 'tool limit' }] }) } as unknown as ConductorPorts;
    const checkpoint = parseSpotCheckpointPolicy(parse(readFileSync('graphs/policies/spot-checkpoint.yaml', 'utf8'))).policy!;
    const d = { dir, policy: loadFleetConductorPolicy(), checkpoint, ports, deferChores: true, now: new Date('2026-12-23T01:00:00Z'), runId: 'scene' };
    nodeAutopsy(d);
    nodeRoute(d);
    const actual = readLedger(d).goals;
    if (actual.old?.status !== 'routed' || actual.old.cls !== 'git-worktree') return simWorldFailure(JSON.stringify(actual.old), 'old card is renamed and actually reopened');
    if (actual.cut?.status !== 'verified' || !actual.cut.goesOn || actual.cut.wait) return simWorldFailure(JSON.stringify(actual.cut), 'unclassified tool-cut work goes on from its checkpoint');
    for (const [id, , cls] of cases) {
      const row = actual[id];
      ctx.recorder.event('fleet.autopsy', { id, cls: row?.cls, status: row?.status, wait: row?.wait });
      if (row?.cls !== cls) return simWorldFailure(JSON.stringify(row), `${id} class ${cls}`);
    }
    const unknown = actual.unknown;
    if (unknown?.status !== 'autopsy' || unknown.wait?.code !== 'cause-unnamed') return simWorldFailure(JSON.stringify(unknown), 'unnamed cause waits for the doctor rather than closing');
    const doctor = liveDeps(ctx.universeRoot);
    const reading = await withPolicies({ window_h: 24, settle_min: 0, fleet_card_wait_min: 0 }, async () => doctor.fleet?.(d.now));
    const answer = reading?.open.find(f => f.goal === 'answer');
    const silent = reading?.open.find(f => f.goal === 'unknown');
    if (answer?.cause !== 'disk-full' || answer.way !== 'again' || !silent || silent.way !== null) return simWorldFailure(JSON.stringify(reading?.open), 'doctor sees both waiting goals without inventing an answer');
    if (!doctor.sendGoal) return simWorldFailure('missing sendGoal', 'doctor has its real queue door');
    await withPolicies({ fleet_note_chars: 500 }, async () => doctor.sendGoal!(answer, d.now));
    nodeHarvest(d);
    const moved = readLedger(d).goals.answer;
    if (moved?.status !== 'verified' || moved.wait || moved.cls !== 'disk-full') return simWorldFailure(JSON.stringify(moved), 'doctor answer clears the wait and takes its way');
    const first = asked.filter(id => id.startsWith('cause-unnamed:unknown:')).length;
    const next = readLedger(d);
    next.goals.next = { ...next.goals.tool!, id: 'next', status: 'autopsy', summary: 'no tool ran', attempts: 0 };
    writeFileSync(ledgerPath({ dir }), JSON.stringify(next));
    nodeAutopsy({ ...d, now: new Date('2026-12-23T06:59:59Z') });
    if (readLedger(d).goals.next?.status === 'autopsy') return simWorldFailure('next goal still in autopsy', 'silence does not hold the next round');
    if (first !== 1 || asked.filter(id => id.startsWith('cause-unnamed:unknown:')).length !== 1) return simWorldFailure(JSON.stringify(asked), 'no second question before six hours');
    nodeAutopsy({ ...d, now: new Date('2026-12-23T07:00:00Z') });
    const retry = readLedger(d);
    if (retry.goals.unknown?.status !== 'verified' || !retry.goals.unknown.triedHosts.includes('synthetic-a')) return simWorldFailure(JSON.stringify(retry.goals.unknown), 'silent doctor leads to one retry on another server');
    Object.assign(retry.goals.unknown!, { status: 'autopsy', batch: 'batch-second', host: 'synthetic-b', summary: 'second body stopped\nits own last line' });
    writeFileSync(ledgerPath({ dir }), JSON.stringify(retry));
    nodeAutopsy({ ...d, now: new Date('2026-12-23T07:01:00Z') });
    const closed = readLedger(d).goals.unknown;
    if (closed?.status !== 'card' || closed.cls !== 'cause-unnamed' || closed.why !== 'its own last line' || closed.wait) return simWorldFailure(JSON.stringify(closed), 'second unnamed failure closes with a fixed cause word and its own last line');
    ctx.recorder.event('fleet.doctor', { answered: moved.status, silent: closed.status, cause: closed.cls, questions: first });
    return { ok: true };
  },
}];
