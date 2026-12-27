import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore } from '../../../agent-mission/mission-out.js';
import { runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { nodeHarvest, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadCouncil, readSources } from '../../../kit/pipeline-council/node.js';
import { evalSignal } from '../../../kit/pipeline-council/index.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { mainRedTick } from '../../../land-graph/train/main-red-kpi.js';
import { placeRepair } from './GOAL-MAIN-RED-AUTO-RECOVER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

// No process changes. setsid, double-fork, sync-busy, reaper, Windows and inherited fd are N/A.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-KNOWN-FAILING-TESTS-CLEAR-PROOF',
  title: 'LAND counts baseline failures, retries a busy conductor and closes only the landed repair',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = new Date('2026-12-21T03:00:00Z');
    const at = now.toISOString();
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const read = () => JSON.parse(readFileSync(join(root, 'land-graph/known-tests.json'), 'utf8'));
    const host = 'fixture-' + ctx.seed;
    const head = 'a'.repeat(40), main = 'b'.repeat(40);
    const testId = 'src/ux-sim/sim-world/supervisors/GOAL-MAIN-KNOWN-FAILING-TESTS-CLEAR-PROOF.sim.test.ts > a confirmed main failure reaches a real fleet launch and clears only after landing';
    const job = { schema: 1, key: 'sample', kind: 'pregate-light', by: 'test', params: { pr: '1', head },
      status: 'running' as const, attempt: 1, submittedAt: at, queuedAt: at, updatedAt: at, host };
    const payload = { head, measuredMain: main, grade: 'L2', focused: ['src/ux-sim/sim-world/supervisors/GOAL-MAIN-KNOWN-FAILING-TESTS-CLEAR-PROOF.sim.test.ts'],
      steps: [{ name: 'focused', exit: 1 }], failure: 'focused',
      focusedBaseline: { mainSha: main, newRed: ['new regression'], preexisting: [testId] } };
    const result = runPregateLightJob(job, { stateRoot: root, seatState: root, now: () => +now, timeoutMs: 1000,
      ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 1,
        stdout: '__GATE_DESK_PREGATE_BEGIN__\n' + JSON.stringify(payload) + '\n__GATE_DESK_PREGATE_END__', stderr: '' }) });
    const gate = mainRatchetGate(root, () => main, async () => [], undefined, undefined, undefined, () => now);
    const tick = () => mainRedTick(root, now, gate.pin, undefined, { brain: async () => 'P0 surgery STRUCTURAL' });
    const lock = join(dir, 'conductor.lock');
    writeJsonAtomic(lock, { run: 'busy', at });
    await tick();
    const pending = read().rows[0];
    if (!('rc' in result && result.rc === 1) || read().rows.length !== 1 || pending.testId !== testId ||
        pending.owner !== 'RECOVERY' || pending.reporter !== 'pregate:sample' || pending.firstSeen !== at || pending.dispatched)
      return { ok: false, reason: 'baseline or busy retry', diff: JSON.stringify(read()) };
    unlinkSync(lock);
    const store = createMissionOutStore(root, { now: () => now });
    const outputPath = join(root, 'report');
    const m = store.create({ agent: 'codex', prompt: 'test', cwd: root, outputPath, targetOutputPath: outputPath + '.done' });
    writeFileSync(outputPath, 'MAIN_FAIL: ' + testId);
    await store.complete(m.missionId);
    await tick();
    await tick();
    const { policy } = loadCouncil();
    const signal = policy.signals.find(s => s.id === 'known_failing_tests_on_main')!;
    const verdict = async () => evalSignal(signal, await readSources({ ...policy,
      sources: { known_tests: policy.sources.known_tests! } }, root, +now), +now);
    const red = await verdict();
    const { launches, deps } = placeRepair(dir, host, now);
    if (red.stage !== 'land' || !red.red || red.values[0] !== 1 || launches.length !== 1 || !launches[0]?.includes(testId)
        || Object.keys(readLedger({ dir }).goals).length !== 1)
      return { ok: false, reason: 'repair dispatch', diff: JSON.stringify({ red, launches, ledger: read() }) };
    const pr = 27;
    nodeHarvest({ ...deps, ports: { ...deps.ports,
      readMission: () => ({ status: 'done', summary: 'CHILD_RESULT ' + pending.goalId + ' pr=27 head=' + head }),
      prView: () => ({ state: 'OPEN', head, title: pending.goalId, branch: pending.goalId, labels: [], isDraft: false }) } });
    await gate.landed(28, main);
    await tick();
    if (read().rows[0].pr !== pr || read().rows[0].closed) return { ok: false, reason: 'wrong repair', diff: JSON.stringify(read()) };
    await gate.landed(pr, main);
    await tick();
    const green = await verdict();
    ctx.recorder.event('land.known-tests', { count: red.values[0], launches: launches.length, after: green.values[0] });
    return read().rows[0].closed && !green.red && green.values[0] === 0
      ? { ok: true } : { ok: false, reason: 'closure', diff: JSON.stringify(read()) };
  },
}];
