import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireRunLock, releaseRunLock, runLockPath } from '../../../autopilot/mission-run-lock.js';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { missionClaim } from '../../../llm/brain-relay/mission-claim.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-RUN-ONE-PER-GOAL-REST-HQ-ATOMIC-CLAIM',
  title: 'Two servers must not start the same goal and branch',
  async run(ctx) {
    // E1: The pre-existing local lock still excludes a second local run.
    const lockDir = join(ctx.universeRoot, 'local-locks');
    if (!acquireRunLock('mission-one', { baseDir: lockDir }) || acquireRunLock('mission-one', { baseDir: lockDir })) {
      return simWorldFailure('local mission lock did not exclude a second owner', 'local-lock-regression');
    }
    releaseRunLock('mission-one', { baseDir: lockDir });
    if (!acquireRunLock('mission-one', { baseDir: lockDir })) {
      return simWorldFailure('local mission lock could not be taken after release', 'local-lock-regression');
    }
    releaseRunLock('mission-one', { baseDir: lockDir });
    writeFileSync(runLockPath('incomplete', { baseDir: lockDir }), '');
    if (acquireRunLock('incomplete', { baseDir: lockDir })) {
      return simWorldFailure('incomplete local mission lock was overwritten', 'local-lock-regression');
    }

    const proof = { kind: 'sim', ref: 'supervisors/MISSION-RUN-ONE-PER-GOAL-REST-HQ-ATOMIC-CLAIM', status: 'exists' };
    const contract = { contract: 'goal-contract@1', goal: 'same-goal', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: 'one run', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'local exclusion', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'two relay workers', proof }] };
    const prompt = `Make the same change\n\n## CONTRACT\n\n\`\`\`yaml\n${JSON.stringify(contract)}\n\`\`\`\n`;
    const race = async (name: string, prompts: readonly [string, string], detached: readonly [boolean, boolean], local: readonly [boolean, boolean] = [false, false], known = 2) => {
    const policy = { ...RELAY_OFF, enabled: true };
    const db = join(ctx.universeRoot, name, 'hq', 'claims.sqlite');
    const handler = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'synthetic',
      tailnetPeer: () => '100.64.0.7', refOf: () => null, provider: () => { throw new Error('unexpected brain'); },
      endSession: () => 0, record: () => {}, workerMissionClaim: (action, goal, branch, owner) => missionClaim(db, action, goal, branch, owner) });
    let arrivals = 0;
    let open!: () => void;
    const both = new Promise<void>(resolve => { open = resolve; });
    const claimStatuses: number[] = [];
    const spots = ['one', 'two'].map((host, index) => {
      const root = join(ctx.universeRoot, name, host), cwd = join(root, 'work');
      mkdirSync(cwd, { recursive: true });
      for (const args of [['init', '-q', '-b', 'same-branch'], ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base', '--allow-empty']]) {
        const result = Bun.spawnSync(['git', ...args], { cwd, stderr: 'pipe' });
        if (!result.success) throw new Error(`git setup failed: ${result.stderr.toString()}`);
      }
      if (detached[index]) {
        const result = Bun.spawnSync(['git', 'checkout', '--detach', '-q'], { cwd, stderr: 'pipe' });
        if (!result.success) throw new Error(`git detach failed: ${result.stderr.toString()}`);
      }
      const store = createMissionOutStore(root);
      const record = store.create({ agent: local[index] ? 'claude' : 'acp-hq-relay', prompt: prompts[index]!, cwd,
        outputPath: join(root, 'internal'), targetOutputPath: join(root, 'result'), keepsWork: true });
      return { host, root, store, record };
    });
    const starts: string[] = [];
    const work = spots.map(({ host, root, record }, index) => runMissionOutWorker(root, record.missionId, local[index] ? async rec => {
      starts.push(host);
      writeFileSync(rec.outputPath, 'finished');
      return { code: 0 };
    } : undefined, {
      relay: { env: { PATH: process.env.PATH, HOME: root, ELANOUS_LLM_MODEL: 'hq:claude', ELANOUS_MISSION_RELAY_HOST: host },
        slotsDir: join(root, 'slots'), relay: { url: () => 'http://hq.invalid', token: () => 'synthetic', fetch: (async (url, init) => {
          if (String(url).endsWith('/mission-claim')) {
            const response = await handler.handle(new Request(url, init));
            if (JSON.parse(String(init?.body)).action === 'acquire') {
              claimStatuses.push(response.status);
              if (++arrivals === known) open();
              await Promise.race([both, Bun.sleep(2_000)]);
            }
            return response;
          }
          if (String(url).endsWith('/close')) return Response.json({ parkedEnded: 0 });
          starts.push(host);
          return new Response([JSON.stringify({ admitted: { ref: 'claude:sim' } }), JSON.stringify({ event: { type: 'text', delta: 'finished' } }), JSON.stringify({ done: true })].join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
        }) as typeof fetch } },
    }));
    await Promise.all(work);
    // A worker that does not know its goal or branch asks for nothing and stands in nobody's way.
    if (known < 2) return starts.length === 2 && claimStatuses.join(',') === Array(known).fill(200).join(',') ? null
      : simWorldFailure(`${name}: a worker without a known goal and branch must not stop another; started ${starts.join(',')}, answers ${claimStatuses.join(',')}`, 'unknown-identity-blocks');
    if (starts.length !== 1) return simWorldFailure(`expected exactly one server to begin; observed ${starts.length}: ${starts.join(',')}`, 'cross-server-started-twice');
    if (claimStatuses.slice().sort().join(',') !== '200,409') return simWorldFailure(`${name}: expected 200 and 409; observed ${claimStatuses.join(',')}`, 'cross-server-claim-outcomes');
    return null;
    };
    for (const [name, prompts, detached, known] of [
      ['contract', [prompt, prompt], [false, false], 2],
      ['detached-attached', [prompt, prompt], [true, false], 1],
      ['legacy-contract', ['Make the same change', prompt], [false, false], 1],
      ['legacy-detached', ['Make the same change', 'Make the same change'], [true, false], 0],
    ] as const) {
      const failure = await race(name, prompts, detached, [false, false], known);
      if (failure) return failure;
    }
    const mixed = await race('mixed-local-relay', [prompt, prompt], [false, false], [true, false]);
    if (mixed) return mixed;
    const nonrelay = await race('local-local', [prompt, prompt], [false, false], [true, true]);
    if (nonrelay) return nonrelay;
    return { ok: true };
  },
}];
