import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-MAIN-REPAIR-WITHOUT-EVIDENCE-SPEAKS-E1',
  title: 'A failed missing-evidence alert is retried without repeating the note',
  async run(ctx) {
    const now = new Date('2026-12-23T00:00:00Z');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', ctx.universeRoot);
    reportTests(ctx.universeRoot, 'pregate', now, ['src/seed.test.ts > seed']);
    await knownTestTick(ctx.universeRoot, now);
    const file = join(dir, 'ledger.json');
    const ledger = JSON.parse(readFileSync(file, 'utf8')) as { goals: Record<string, GoalRow>; batches: Record<string, unknown> };
    const model = Object.values(ledger.goals)[0]!;
    const id = 'MAIN-RED-UNKNOWN';
    ledger.goals = { [id]: { ...model, id, repairKey: undefined, goal: `${id} — repair main\n\nTask: Repair the failure.` } };
    ledger.batches = {};
    writeFileSync(file, JSON.stringify(ledger));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { 'main-red': 'mission' }, spot: {} }, limited: {} }));
    let body = 'The main check is red.', notes = 0, mails = 0, launches = 0;
    const unexpected = (): never => { throw Error('unexpected placement port'); };
    const ports: ConductorPorts = {
      boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
      readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
      prView: () => null, hosts: () => ['fixture'], preemptible: () => false, launch: unexpected, openRepairs: () => [],
      missionAvailable: () => missionDoorFor({ nativeLogin: true, relayCli: true, relayEnabled: false, relayUrl: null }),
      accountPin: () => ({ account: null, why: 'sim' }),
      launchMission: () => { launches++; return { ok: true, id: 'sim-repair' }; },
      cellBodies: () => new Map([[id, body]]), cellVersions: () => ['0.4.25'], failureFacts: () => new Map(),
      noteMainRepair: (_cell, _version, _title, reason) => { notes++; body += `\n${reason}`; return true; },
      mail: () => { mails++; return mails > 1; },
    };
    const deps = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
    nodePlace(deps);
    const first = { notes, mails, launches, body, row: readLedger({ dir }).goals[id] };
    nodePlace({ ...deps, now: new Date(+now + 60_000) });
    const second = { notes, mails, launches, body, row: readLedger({ dir }).goals[id] };
    ctx.recorder.event('main-repair.retry', { first, second });
    const ok = first.notes === 1 && first.mails === 1 && first.launches === 0 && second.notes === 1 && second.mails === 2 && second.launches === 0 && second.body === first.body && second.body.includes('Missing failure evidence');
    return ok ? { ok: true } : { ok: false, reason: 'mail retry or single missing-evidence note failed', diff: JSON.stringify({ first, second }) };
  },
}];
