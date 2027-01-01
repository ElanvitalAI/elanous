import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, registerManualShipBatch, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMissionOutStore } from '../../../agent-mission/mission-out.js';
import { prepareHqRelayMission } from '../../../agent-mission/hq-relay-mission.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-PR-TITLE-IS-THE-GOAL-HEADING',
  title: 'Relay shipment uses its goal heading',
  async run(ctx) {
    const relayAndMissions = async (): Promise<SimWorldScenarioOutcome> => {
    const titles: string[] = [];
    const errors: string[] = [];
    for (const [i, prompt] of ['Read first: DIRECTOR\n\n# The actual goal heading\n\nDetails', 'No heading here', '# None', '# '].entries()) {
      const root = join(ctx.universeRoot, `heading-${i}`), cwd = join(root, 'work');
      const gitRoot = mkdtempSync(join(tmpdir(), 'heading-'));
      mkdirSync(cwd, { recursive: true });
      const git = (...args: string[]) => {
        const r = Bun.spawnSync(['git', ...args], { cwd, stderr: 'pipe' });
        if (!r.success) throw new Error(r.stderr.toString());
      };
      git('init', '-q', '--separate-git-dir', join(gitRoot, 'repo.git'));
      git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base', '--allow-empty');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      const store = createMissionOutStore(root);
      const record = store.create({ agent: 'acp-hq-relay', cwd, prompt, outputPath: join(root, 'internal'), targetOutputPath: join(root, 'result') });
      const fetchRelay = (async (_input, init) => {
        const req = JSON.parse(String(init?.body));
        titles.push(req.title);
        return Response.json({ head: req.expectedHead, url: 'https://hq.invalid/pull/501' });
      }) as typeof fetch;
      const worker = await prepareHqRelayMission(record, { env: { PATH: process.env.PATH, HOME: root, ELANOUS_LLM_MODEL: 'hq:sim', ELANOUS_MISSION_RELAY_HOST: 'sim' }, slotsDir: join(root, 'slots'), shipQueueDir: join(root, 'queue'), relay: { url: () => 'http://hq.invalid', token: () => 'test', fetch: fetchRelay } });
      try {
        writeFileSync(join(cwd, 'work.txt'), 'work');
        git('add', 'work.txt');
        git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'work');
        try { await worker.publish(); } catch (e) { errors.push(String(e)); }
      } finally { await worker.release(); rmSync(gitRoot, { recursive: true, force: true }); }
    }
    if (JSON.stringify(titles) !== JSON.stringify(['The actual goal heading', 'work', 'work', 'work']) || errors.length !== 0) return { ok: false, reason: 'wrong-title', diff: JSON.stringify({ titles, errors }) };
    const dir = join(ctx.universeRoot, 'conductor');
    mkdirSync(dir, { recursive: true });
    const conductorTitles: string[] = [];
    const policy = loadFleetConductorPolicy();
    const ports = { preemptible: () => true, hosts: () => ['worker'],
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 4 } }, envelopes: [1, 2, 3, 4].map(n => ({ id: `G${n}`, state: 'done', summary: `CAPSULE_SHIP G${n} branch=fleet/g${n} head=${'a'.repeat(40)}` })) }),
      shipToHq: ({ title }: { title: string }) => { conductorTitles.push(title); return { ok: true, pr: 501, head: 'a'.repeat(40) }; },
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-26T00:00:00Z'), policy, ports, runId: 'title-scene' };
    if (!registerManualShipBatch(d, { id: 'batch', host: 'worker', env: policy.ship.env, goals: [1, 2, 3, 4].map(n => ({ id: `G${n}`, title: `Cell ${n}` })) })) return { ok: false, reason: 'registration-failed', diff: 'manual batch registration refused' };
    const ledger = readLedger(d);
    const goals = ['Read first: DIRECTOR\n\n# The capsule heading\n\nWork', 'No heading', '# None', '# '];
    for (const [i, goal] of goals.entries()) ledger.goals[`G${i + 1}`]!.goal = goal;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    nodeHarvest(d);
    await nodeShipRound(d);
    if (conductorTitles.length !== 1 || conductorTitles[0] !== 'The capsule heading') return { ok: false, reason: 'wrong-conductor-title', diff: JSON.stringify(conductorTitles) };
    const after = readLedger(d);
    for (const id of ['G2', 'G3', 'G4']) if (!after.goals[id]?.ship?.why?.includes('Goal heading is missing')) return { ok: false, reason: 'conductor-refusal-missing', diff: JSON.stringify(after.goals[id]?.ship) };
    const missionDir = join(ctx.universeRoot, 'missions');
    const missionHarvest = loadMissionHarvestPolicy();
    const missionTitles: string[] = [];
    for (const [i, goalText] of ['Read first: DIRECTOR\n\n# The mission heading', 'No heading', '# None', '# '].entries()) {
      const reg = registerSupervisorMission(missionDir, missionHarvest, { missionId: `0000000${i + 1}-aaaa-4bbb-8ccc-000000000001`, host: 'worker', cell: `M${i + 1}`, version: '9.9.9', priority: 'P1', title: 'Different cell title', goalText, branch: `OP/m${i + 1}`, checkout: '~/work', base: 'main', seat: 'OP', claim: false }, d.now);
      if (!reg.ok) return { ok: false, reason: 'mission-register-failed', diff: reg.why };
    }
    const missionPorts = { readMission: () => ({ status: 'done', summary: 'complete' }), missionBranch: () => ({ ahead: 1, head: 'b'.repeat(40) }), missionPushCheck: () => ({ ok: true }), missionInMain: () => ({ landed: false, missing: 1 }), mainSubjects: () => [],
      shipToHq: ({ title }: { title: string }) => { missionTitles.push(title); return { ok: true, pr: 502, head: 'b'.repeat(40) }; },
    } as unknown as ConductorPorts;
    const md = { ...d, dir: missionDir, ports: missionPorts, missionHarvest };
    nodeHarvest(md);
    await nodeShipRound(md);
    if (missionTitles.length !== 1 || missionTitles[0] !== 'The mission heading') return { ok: false, reason: 'wrong-mission-title', diff: JSON.stringify(missionTitles) };
    const missions = readLedger(md);
    for (const id of ['M2', 'M3', 'M4']) if (!missions.goals[id]?.ship?.why?.includes('Goal heading is missing')) return { ok: false, reason: 'mission-refusal-missing', diff: JSON.stringify(missions.goals[id]?.ship) };
    return { ok: true };
    };
    const first = await relayAndMissions();
    if (!first.ok) return first;
    const policy = loadFleetConductorPolicy();
    const now = new Date('2026-12-26T00:00:00Z');
    async function shipment(name: string, title: unknown) {
      const dir = join(ctx.universeRoot, name); mkdirSync(dir, { recursive: true });
      const goal = { id: 'CELL', version: '0.4.29', kind: 'implement', world: 'supervisors', priority: 'P1', title, done: 'works', route: 'goal', why: '', status: 'ship', attempts: 0, at: now.toISOString(), triedHosts: [], goal: typeof title === 'string' && title.trim() && title.trim().toLowerCase() !== 'none' ? 'Read first: DIRECTOR\n\n# The actual goal heading\nWork' : 'No heading', summary: 'finished', ship: { host: 'fake', branch: 'fleet/cell', tries: 0 } };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { CELL: goal }, batches: {}, pregates: {} }));
      const sent: string[] = [];
      const ports = { shipToHq: (input: { title: string }) => { sent.push(input.title); return { ok: true, pr: 77, head: 'a'.repeat(40) }; }, mail: () => true, boardSet: () => true } as unknown as ConductorPorts;
      const deps = { dir, runId: name, now, policy, ports } as ConductorDeps;
      await nodeShipRound(deps);
      return { sent, goal: readLedger(deps).goals.CELL! };
    }
    const valid = await shipment('valid', 'The actual goal heading');
    if (valid.sent[0] !== 'The actual goal heading') return simWorldFailure('C1 title differs from goal heading', JSON.stringify(valid.sent));
    for (const [name, title] of [['missing', undefined], ['blank', '   '], ['none', 'None']] as const) {
      const refused = await shipment(name, title);
      if (refused.sent.length !== 0 || !String(refused.goal.ship?.why ?? refused.goal.why).includes('heading')) return simWorldFailure('C2 E1 missing heading was not refused', JSON.stringify({ name, refused }));
    }
    ctx.recorder.event('goal-heading-shipped', { title: valid.sent[0], missingRefused: true });
    return { ok: true };
  },
}];
