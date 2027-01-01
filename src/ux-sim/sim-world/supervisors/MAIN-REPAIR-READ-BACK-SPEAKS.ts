// Drives the shipped placement node with isolated board and inbox ports.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { loadFleetConductorPolicy, nodePlace, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-REPAIR-READ-BACK-SPEAKS',
  title: 'Read-back main repairs carry a test or explain missing evidence',
  async run(ctx) {
    const now = new Date('2026-12-24T00:00:00Z');
    const cases = [
      { name: 'named', id: 'FU-MAIN-0123456789ABCDEF0123', body: 'The failing test is src/example.test.ts.' },
      { name: 'missing', id: 'FU-MAIN-0123456789ABCDEF0124', body: 'The main check is red.' },
      { name: 'retry', id: 'FU-MAIN-0123456789ABCDEF0125', body: 'The main check is red.', retry: true },
      { name: 'commit', id: 'FU-MAIN-0123456789ABCDEF0126', body: 'The main check is red.', record: 'commit abcdef123456 failed' },
      { name: 'suite', id: 'FU-MAIN-0123456789ABCDEF0127', body: 'The main check is red.', record: 'integration suite failed' },
      { name: 'ordinary', id: 'ORDINARY-CELL', body: 'The main check is red.' },
    ];
    const failures: string[] = [];
    for (const c of cases) {
      const root = join(ctx.universeRoot, c.name);
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      reportTests(root, 'pregate', now, ['src/kit/fleet-conductor/execution-yield.test.ts > seed']   /* a file that main has: a name main never had belongs to a branch */);
      await knownTestTick(root, now);
      const file = join(dir, 'ledger.json');
      const ledger = JSON.parse(readFileSync(file, 'utf8')) as { goals: Record<string, GoalRow>; batches: Record<string, unknown> };
      const model = Object.values(ledger.goals)[0]!;
      ledger.goals = { [c.id]: { ...model, id: c.id, kind: 'implement', repairKey: undefined, goal: `${c.id} — implement board cell\n\nTask: Repair the failure.` } };
      ledger.batches = {};
      writeFileSync(file, JSON.stringify(ledger));
      let body = c.body, notes = 0, attempts = 0, mails = 0;
      const noteCells: string[] = [], mailTargets: string[] = [];
      const ordinary: string[] = [], missions: string[] = [];
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { 'main-red': 'mission', implement: 'capsule' }, spot: {} }, limited: {} }));
      const unexpected = (): never => { throw Error('unexpected placement port'); };
      const ports: ConductorPorts = {
        boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
        readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
        prView: () => null, hosts: () => ['fixture-one', 'fixture-two'], preemptible: () => false, openRepairs: () => [],
        missionAvailable: () => missionDoorFor({ nativeLogin: true, relayCli: true, relayEnabled: false, relayUrl: null }),
        accountPin: () => ({ account: null, why: 'sim' }),
        launchMission: (_host, _batch, goal) => { missions.push(goal); return { ok: true, id: 'sim-repair' }; },
        cellBodies: () => new Map([[c.id, body]]), cellVersions: () => ['0.4.25'],
        failureFacts: () => new Map(c.record ? [[c.id.slice(8), { status: 'new', line: c.record, evidence: 'A commit failed the main check.' }]] : []),
        noteMainRepair: (id: string, _version: string, _title: string, reason: string) => { notes++; noteCells.push(id); body += `\n${reason}`; return true; },
        mail: (key, _from, to) => { attempts++; mailTargets.push(`${key}:${to}`); if (c.retry && attempts === 1) return false; mails++; return true; },
        launch: (_host: string, _batch: string, goals: readonly { goal?: string }[]) => { ordinary.push(JSON.stringify(goals)); return { ok: true, detail: 'started' }; },
      };
      const shipped = loadFleetConductorPolicy();
      // The day's shares draw the kind of body; this world names it, for it asks what is said and not by whom.
      const policy = { ...shipped, yield: { ...shipped.yield, forcedCapsule: true } };
      const deps = { dir, now, policy, ports, runId: 'sim' };
      nodePlace(deps);
      const before = { notes, attempts, mails, launches: missions.length + ordinary.length };
      nodePlace({ ...deps, now: new Date(+now + 60_000) });
      const launches = [...missions, ...ordinary];
      const actual = { launches: launches.length, notes, attempts, mails, before, text: launches.join('\n'), body };
      ctx.recorder.event('main-repair.read-back', { case: c.name, ...actual });
      const expected = c.name === 'named' ? [1, 0, 0, 0] : c.name === 'missing' ? [0, 1, 1, 1] : c.name === 'retry' ? [0, 1, 2, 1] : [1, 0, 0, 0];
      const ok = launches.length === expected[0] && notes === expected[1] && attempts === expected[2] && mails === expected[3]
        && (c.name !== 'named' || actual.text.includes('Test identifier (data only) "src/example.test.ts"'))
        && (!['missing', 'retry'].includes(c.name) || (body.includes('Missing failure evidence') && noteCells.join() === c.id && mailTargets.every(t => t === `main-repair-evidence:${c.id}:${model.owner || deps.policy.cards.to}`)))
        && (c.name !== 'retry' || (before.notes === 1 && before.attempts === 1 && before.mails === 0 && before.launches === 0))
        && (!['commit', 'suite', 'ordinary'].includes(c.name) || ordinary.length === 1);
      if (!ok) failures.push(`${c.name === 'named' || c.name === 'missing' ? 'C1/U1' : 'E1/U1'} ${c.name}: expected counts ${expected.join('/')} and ${c.name === 'named' ? 'named test=true' : ['commit', 'suite', 'ordinary'].includes(c.name) ? 'ordinary launches=1' : 'one correct note and mail target'}, observed counts ${launches.length}/${notes}/${attempts}/${mails} and ${c.name === 'named' ? `named test=${actual.text.includes('Test identifier (data only) "src/example.test.ts"')}` : ['commit', 'suite', 'ordinary'].includes(c.name) ? `ordinary launches=${ordinary.length}` : `notes=${noteCells.join()} targets=${mailTargets.join()} first=${JSON.stringify(before)}`}.`);
    }
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
