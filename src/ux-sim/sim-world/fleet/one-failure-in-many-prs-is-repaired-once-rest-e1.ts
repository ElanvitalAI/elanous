// Two PRs see one failure on main, while both also modify the failing file.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { nodeHarvest } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { placeRepair } from '../supervisors/GOAL-MAIN-RED-AUTO-RECOVER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-FAILURE-IN-MANY-PRS-IS-REPAIRED-ONCE-REST-E1',
  title: 'Two pull requests touch the file of one shared failure',
  async run(ctx) {
    const root = ctx.universeRoot, now = new Date('2026-12-23T14:54:00Z');
    const file = 'src/example.test.ts', failure = 'src/example.test.ts > shared failure';
    const prs = [101, 102].map(number => ({ number, title: `PR ${number}`, body: '', state: 'OPEN', updatedAt: now.toISOString(), files: [{ path: file }] }));
    assert.deepEqual(prs.map(pr => pr.files.map(f => f.path)), [['src/example.test.ts'], ['src/example.test.ts']]);
    mkdirSync(root, { recursive: true });
    const origin = join(root, 'origin.git'), repo = join(root, 'repo');
    mkdirSync(origin, { recursive: true });
    const gitCmd = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    gitCmd(origin, 'init', '-q', '--bare', '-b', 'main');
    gitCmd(root, 'clone', '-q', origin, repo);
    mkdirSync(join(repo, 'src'));
    writeFileSync(join(repo, file), "import { expect, test } from 'bun:test';\nimport { value } from './value';\ntest('shared failure', () => expect(value).toBe(1));\n");
    writeFileSync(join(repo, 'src/value.ts'), 'export const value = 0;\n');
    gitCmd(repo, 'add', '.'); gitCmd(repo, 'commit', '-qm', 'baseline'); gitCmd(repo, 'push', '-q', 'origin', 'HEAD:main');
    const redHead = gitCmd(repo, 'rev-parse', 'HEAD');
    assert.equal(spawnSync('bun', ['test', file], { cwd: repo }).status, 1, 'the named test fails before repair');
    for (const pr of prs) reportTests(root, `pregate:${pr.number}`, now, [failure], undefined, undefined, undefined, redHead);
    const git = (args: readonly string[]) => { const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' }); return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }; };
    const rows = await knownTestTick(root, now, undefined, git);
    assert.equal(rows.filter(r => !r.closed).length, 1, 'one shared failure record');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const waiting = placeRepair(dir, 'fixture-a', now, { openPrs: () => prs });
    const held = Object.values(readLedger({ dir }).goals).filter(g => g.kind === 'main-red');
    assert.equal(held.length, 1, 'one shared repair goal');
    assert.equal(waiting.launches.length, 0, 'a shared file held by an open PR remains protected');
    assert.equal(held[0]?.wait?.code, 'file-lane', 'the existing file-lane hold stays in place');
    let ended: { status: 'done'; summary: string; testedGreen?: true } | null = null;
    const { launches, deps } = placeRepair(dir, 'fixture-a', now, { openPrs: () => [], readMission: () => ended ? { ...ended, id: 'sim-repair' } : { status: 'running', id: 'sim-repair' } });
    const goals = Object.values(readLedger({ dir }).goals).filter(g => g.kind === 'main-red');
    assert.equal(launches.length, 1, 'the shared failure launches exactly one repair after the lane clears');
    reportTests(root, 'pregate:102-again', now, [failure]);
    const repeated = await knownTestTick(root, now, undefined, git);
    assert.equal(repeated.filter(r => !r.closed).length, 1, 'repeated reports retain one failure record');
    const again = placeRepair(dir, 'fixture-a', now, { openPrs: () => [] });
    assert.equal(again.launches.length, 0, 'a running repair is not launched twice');

    // The outside repairer changes the broken source once; the real mission worker must measure its test and the conductor harvest its receipt.
    writeFileSync(join(repo, 'src/value.ts'), 'export const value = 1;\n');
    gitCmd(repo, 'add', 'src/value.ts'); gitCmd(repo, 'commit', '-qm', 'repair'); gitCmd(repo, 'push', '-q', 'origin', 'HEAD:main');
    const greenHead = gitCmd(repo, 'rev-parse', 'HEAD');
    assert.equal(spawnSync('bun', ['test', file], { cwd: repo }).status, 0, 'the repaired test passes');
    const home = join(root, 'server'); mkdirSync(home, { recursive: true });
    const store = createMissionOutStore(home);
    const mission = store.create({ agent: 'codex', cwd: repo, prompt: launches[0]!, deliverable: 'code', outputPath: join(home, 'internal'), targetOutputPath: join(home, 'answer') });
    let brains = 0;
    await runMissionOutWorker(home, mission.missionId, async () => { brains++; return { code: 1, stderr: 'unexpected brain', turns: 1 }; }, { bodyOrder: a => [a], seat: async () => null });
    const result = store.read(mission.missionId)!;
    const reply = store.replies(mission.missionId).find(r => r.done)?.text;
    assert.equal(result.status, 'completed', 'the repair worker completes');
    assert.equal(brains, 0, 'the worker independently verifies the repaired test');
    assert.ok(reply, 'the worker produces a completion receipt');
    ended = { status: 'done', summary: reply, ...(result.testedGreen ? { testedGreen: true } : {}) };
    nodeHarvest({ ...deps, now: new Date(+now + 600_000) });
    const finished = readLedger({ dir }).goals[rows[0]!.goalId]!;
    assert.equal(finished.status, 'done', 'the shared repair completes');
    assert.equal(finished.greenReceipt, `test green ${greenHead} 1 pass 0 fail`, 'completion cites the actual repaired test');
    reportTests(root, 'pregate:102-late', new Date(+now + 660_000), [failure], undefined, undefined, undefined, redHead);
    const closed = await knownTestTick(root, new Date(+now + 660_000), undefined, git);
    assert.equal(closed.filter(r => !r.closed).length, 0, 'the old shared failure closes');
    assert.equal(placeRepair(dir, 'fixture-a', new Date(+now + 660_000), { openPrs: () => [] }).launches.length, 0, 'the other PR cannot launch a second repair from its old report');
    ctx.recorder.event('shared-failure', { prs: [101, 102], records: rows.length, goals: goals.length, launches: launches.length });
    return { ok: true };
  },
}];