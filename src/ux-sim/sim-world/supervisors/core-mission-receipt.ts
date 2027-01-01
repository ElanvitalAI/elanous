// Exercise real mission execution and harvest, with a synthetic brain and GitHub edge.
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';

/** Independent proof of the real mission-worker → harvest → Git push leg. The fleet CLI is not exercised here. */
export async function checkMissionReceiptHarvest(root: string): Promise<void> {
  const gitRoot = mkdtempSync(join(tmpdir(), 'harvest-proof-'));
  try {
    const repo = join(gitRoot, 'worker');
    const remote = join(gitRoot, 'hq.git');
    const state = join(root, 'mission-receipt');
    const dir = join(state, 'loop-agents', 'fleet-conductor');
    mkdirSync(repo, { recursive: true });
    mkdirSync(remote, { recursive: true });
    mkdirSync(state, { recursive: true });
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(remote, 'init', '--bare', '-q', '-b', 'main');
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'fixture.txt'), 'before\n');
    git(repo, 'add', 'fixture.txt');
    git(repo, 'commit', '-qm', 'base');
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-q', '-u', 'origin', 'main');
    git(repo, 'checkout', '-qb', 'OP/receipt-proof');

    const store = createMissionOutStore(state);
    const record = store.create({ agent: 'codex', prompt: 'Make the fixture change', deliverable: 'code', cwd: repo,
      outputPath: join(state, 'answer.tmp'), targetOutputPath: join(state, 'answer.md') });
    const mp = loadMissionHarvestPolicy();
    assert.equal(registerSupervisorMission(dir, mp, { missionId: record.missionId, host: 'sim-worker', cell: 'SIM-RECEIPT-HARVEST', version: '0.4.29', priority: 'P1', title: 'receipt harvest', branch: 'OP/receipt-proof', checkout: repo, base: 'origin/main', seat: 'OP', claim: false }, new Date()).ok, true);
    let pushes = 0;
    const ports = {
      hosts: () => ['sim-worker'], readBatch: () => null,
      readMission: (_host: string, _batch: string, missionId: string) => {
        const actual = store.read(missionId);
        if (!actual) return { unreachable: 'mission missing' };
        if (actual.status === 'running') return { status: 'running', id: actual.missionId };
        if (actual.status !== 'completed') return { status: 'failed', summary: actual.error ?? actual.status, tried: actual.tried };
        return { status: 'done', id: actual.missionId, summary: actual.result ?? '', agent: actual.agent, tried: actual.tried };
      },
      missionPushCheck: () => ({ ok: true }), missionBranch: (_host: string, checkout: string, branch: string, base: string) => ({ ahead: Number(git(checkout, 'rev-list', '--count', `${base}..${branch}`)), head: git(checkout, 'rev-parse', branch) }),
      missionInMain: (input: { checkout: string; head: string }) => {
        const result = spawnSync('git', ['-C', input.checkout, 'merge-base', '--is-ancestor', input.head, 'origin/main']);
        if (result.status === 0) return { landed: true as const, via: 'ancestor' as const, main: input.head, pr: null };
        if (result.status === 1) return { landed: false as const, missing: 1 };
        return { error: 'main ancestry unreadable' };
      },
      mainSubjects: () => [], openPrForBranch: () => null,
      shipToHq: (input: { repo: string; branch: string }) => {
        git(input.repo, 'push', '-q', 'origin', `${input.branch}:refs/heads/${input.branch}`);
        pushes++;
        return { ok: true as const, pr: 99101, head: git(input.repo, 'rev-parse', input.branch) };
      },
      pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }), boardList: () => [], boardSet: () => true, mail: () => true,
    } as unknown as ConductorPorts;
    const deps: ConductorDeps = { dir, now: new Date(), runId: 'mission-receipt', policy: loadFleetConductorPolicy(), ports, missionHarvest: mp, pregateClock: () => 0 };
    nodeHarvest(deps);
    assert.equal(readLedger(deps).batches[`mission-${record.missionId}`]?.missionId, record.missionId);
    await runMissionOutWorker(state, record.missionId, async rec => {
      writeFileSync(join(repo, 'fixture.txt'), 'after\n');
      git(repo, 'add', 'fixture.txt');
      git(repo, 'commit', '-qm', 'mission work');
      writeFileSync(rec.outputPath, 'mission completed');
      return { code: 0, items: 1, turns: 1 };
    }, { bodyOrder: first => [first] });
    const ended = store.read(record.missionId);
    assert.equal(ended?.status, 'completed');
    assert.equal(ended?.tried?.at(-1)?.class, 'completed');
    nodeHarvest(deps);
    await nodeShipRound(deps);
    assert.equal(git(remote, 'rev-parse', 'refs/heads/OP/receipt-proof'), git(repo, 'rev-parse', 'HEAD'));
    assert.equal(readLedger(deps).goals['SIM-RECEIPT-HARVEST']?.pr, 99101);
    nodeHarvest(deps);
    await nodeShipRound(deps);
    assert.equal(pushes, 1);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind?: string; batch?: string });
    assert.equal(events.filter(event => event.kind === 'mission-harvest-adopted' && event.batch === `mission-${record.missionId}`).length, 1);
    assert.equal(events.filter(event => event.kind === 'mission-harvest-ship' && event.batch === `mission-${record.missionId}`).length, 1);
  } finally {
    rmSync(gitRoot, { recursive: true, force: true });
  }
}
