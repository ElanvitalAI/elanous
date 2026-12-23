// MISSION-APPROVAL-WAIT — 12-22 mission 76d32f7c: the approval review refused its push, it answered `RESULT … blocked=`, and its status
// read «done». The real worker, record store, CLI and harvest node run here; only the agent's exit and the host reads are synthetic.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { createMissionOutStore, registerMissionOutCommand, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { readMissionWorkerEvents } from '../../../agent-mission/mission-worker-events.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import type { SimWorldScenario } from '../types.js';

const REASON = 'Pushing the private source changes sends repository contents to a remote whose ownership is not established.';
const REFUSAL = `ERROR codex_core::tools::router: error=exec_command failed: CreateProcess { message: "Rejected(\\"This action was rejected due to unacceptable risk.\\\\nReason: ${REASON}\\\\nDo not bypass this rejection.\\")" }`;

/** One mission through the real worker: the agent writes `answer`, prints `stderr` and exits 0. */
async function mission(root: string, answer: string, stderr: string) {
  const store = createMissionOutStore(root), id = crypto.randomUUID(), out = join(root, `${id}.out`);
  const record = store.create({ missionId: id, agent: 'codex', prompt: 'Make one change.', cwd: root, outputPath: `${out}.tmp`, targetOutputPath: out });
  await runMissionOutWorker(root, id, async () => { writeFileSync(record.outputPath, answer); return { code: 0, stderr }; }, { progress: () => null });
  let printed = '';
  const cli = async (...args: string[]) => {
    printed = '';
    const program = new Command();
    registerMissionOutCommand(program, { stateRoot: () => root, write: text => { printed += text; } });
    await program.parseAsync(['node', 'eln', 'mission', ...args, '--json']);
    return JSON.parse(printed);
  };
  const states = readMissionWorkerEvents(root, id).flatMap(r => r.event.kind === 'state' ? [r.event.state] : []);
  return { state: (await cli('status', id)).workerState, waiting: await cli('waiting'), last: states.at(-1), tried: store.read(id)!.tried };
}

const cases: Record<string, { title: string; run(root: string): Promise<void> }> = {
  'MISSION-APPROVAL-WAIT-SHOWN': { title: 'A mission stopped by the approval review reads needs-approval and is counted with the exact reason', async run(root) {
    const m = await mission(root, 'Done locally.\nRESULT: CELL blocked=approval required', REFUSAL);
    assert.deepEqual(m.state, { state: 'needs-approval', reason: REASON });
    assert.deepEqual([m.last, m.waiting.count, m.waiting.unread, m.waiting.waiting[0].why], ['needs-approval', 1, 0, REASON]);
  } },
  'MISSION-APPROVAL-WAIT-LATER-ALLOWED': { title: 'A mission refused once and allowed after it proved the owner is done, not waiting', async run(root) {
    const m = await mission(root, `RESULT: CELL pr=42 head=${'a'.repeat(40)}`, REFUSAL);
    assert.deepEqual([m.state.state, m.last, m.waiting.count], ['done', 'done', 0]);
  } },
  'MISSION-APPROVAL-WAIT-WORDS-ONLY': { title: 'An answer that only talks about approval proves no refusal', async run(root) {
    const m = await mission(root, 'The review said: rejected due to unacceptable risk. Reason: none.\nRESULT: CELL blocked=approval required', '');
    // nothing proves that claim, so the mission is no longer «done» on it either (MISSION-BLOCKED-IS-A-CLAIM)
    assert.deepEqual([m.state.state, m.last, m.waiting.count], ['failed', 'failed', 0]);
  } },
  'MISSION-APPROVAL-WAIT-HARVEST': { title: 'The harvester says «waiting for approval» for a refused mission and only for that one', async run(root) {
    const { tried } = await mission(root, 'RESULT: CELL blocked=approval required', REFUSAL);
    for (const [mode, tries] of [['refused', tried], ['other', [{ ...tried![0]!, why: 'completed' }]]] as const) {
      const dir = join(root, mode), missionHarvest = loadMissionHarvestPolicy(), start = new Date('2026-12-22T05:00:00Z');
      assert(registerSupervisorMission(dir, missionHarvest, { missionId: '11111111-aaaa-4bbb-8ccc-000000000002', host: 'sim-pad', cell: 'CELL', version: '0.4.24', priority: 'P1',
        title: 'Simulated', branch: 'OP/cell', checkout: '~/sim/cell', base: 'main', seat: 'SIM', claim: false }, start).ok);
      const d = { dir, now: start, policy: loadFleetConductorPolicy(), missionHarvest, runId: 'sim',
        ports: { readMission: () => ({ status: 'done', summary: 'RESULT: CELL blocked=approval required', tried: tries }) } as unknown as ConductorPorts };
      nodeHarvest(d);
      const goal = readLedger(d).goals.CELL!, rows = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(x => x.includes('mission-awaiting-approval'));
      assert.deepEqual([goal.status, goal.why, rows.length], ['card', mode === 'refused' ? `waiting for approval: ${REASON}` : 'approval required', mode === 'refused' ? 1 : 0]);
    }
  } },
};

export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(cases).map(([id, c]) => ({ id, title: c.title, async run(ctx) {
  const root = join(ctx.universeRoot, id);
  mkdirSync(root, { recursive: true });
  try { await c.run(root); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the mission was read as something else', diff: String(error).slice(0, 1500) }; }
} }));
