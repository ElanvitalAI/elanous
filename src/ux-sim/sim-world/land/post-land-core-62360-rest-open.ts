// POST-LAND-CORE-62360-REST-OPEN — Mission deduplication separates repositories but rejects same-workdir duplicates.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore } from '../../../agent-mission/mission-out.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type MissionRun = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly wallMs: number;
  readonly result: Record<string, unknown>;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-CORE-62360-REST-OPEN',
  title: 'Mission deduplication separates repositories but rejects same-workdir duplicates',
  async run(ctx) {
    const root = ctx.universeRoot;
    const state = join(root, 'mission-state');
    const repositoryA = join(root, 'repository-a');
    const repositoryB = join(root, 'repository-b');
    const samePrompt = join(root, 'summarize.prompt');
    const otherPrompt = join(root, 'different.prompt');
    const fakeBin = join(root, 'fake-bin');
    mkdirSync(state, { recursive: true });
    mkdirSync(repositoryA, { recursive: true });
    mkdirSync(repositoryB, { recursive: true });
    writeFileSync(samePrompt, 'Summarize this repository.');
    writeFileSync(otherPrompt, 'Summarize this repository as a table.');
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const arrivals = new Set<string>();
    let notify!: () => void;
    let notifyThird!: () => void;
    const arrived = new Promise<void>(resolve => { notify = resolve; });
    const thirdArrived = new Promise<void>(resolve => { notifyThird = resolve; });
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const id = new URL(request.url).pathname.slice(1);
      arrivals.add(id);
      if (arrivals.size >= 2) notify();
      if (arrivals.size >= 3) notifyThird();
      await held;
      return new Response('finished');
    } });
    mkdirSync(fakeBin, { recursive: true });
    // This fixture is only a presence marker for the isolated fake brain, not a credential.
    writeFileSync(join(root, '.claude.json'), JSON.stringify({ oauthAccount: { id: 'fake' } }));
    writeFileSync(join(fakeBin, 'claude'), [
      `#!${process.execPath}`,
      "const { readFileSync, writeFileSync } = require('node:fs');",
      "const { missionId } = JSON.parse(process.env.ELANOUS_MISSION_CONTEXT);",
      "const prompt = readFileSync(0, 'utf8');",
      "const output = prompt.match(/Write the final answer to the requested output file: ([^\\n]+)/)?.[1];",
      "if (!output) throw new Error('missing requested output path');",
      `const response = await fetch(new URL(missionId, ${JSON.stringify(server.url.toString())}));`,
      "if (!response.ok) throw new Error('brain server failed');",
      "writeFileSync(output, await response.text());",
    ].join('\n'), { mode: 0o755 });

    const runMission = async (workdir: string, promptFile: string, outputName: string): Promise<MissionRun> => {
      const startedAt = Date.now();
      const cli = await simCli(['mission', 'run', '--agent', 'claude', '--prompt-file', promptFile, '--workdir', workdir, '--out', join(workdir, outputName), '--json'], {
        mode: 'spawn',
        injectTestFlag: false,
        stateRoot: state,
        cwd: root,
        allowPaths: [['mission', 'run']],
        env: { HOME: root, CLAUDE_CONFIG_DIR: root, PATH: `${fakeBin}:${process.env.PATH ?? ''}` },
      });
      const wallMs = Date.now() - startedAt;
      let result: Record<string, unknown>;
      try { result = JSON.parse(cli.stdout.trim()) as Record<string, unknown>; }
      catch (error) { return { ...cli, wallMs, result: { parseError: String(error) } }; }
      return { ...cli, wallMs, result };
    };

    try {
    const independent = await Promise.all([
      runMission(repositoryA, samePrompt, 'repository-a.md'),
      runMission(repositoryB, samePrompt, 'repository-b.md'),
    ]);
    // source: src/agent-mission/mission-out.ts worker startup bound; wait for both real workers to reach the server.
    await Promise.race([arrived, Bun.sleep(15_000).then(() => { throw new Error('workers did not reach the brain server'); })]);
    const store = createMissionOutStore(state);
    const live = independent.map(run => store.read(String(run.result.missionId)));
    const duplicate = await runMission(repositoryA, samePrompt, 'duplicate.md');
    const unrelatedInput = await runMission(repositoryA, otherPrompt, 'different.md');
    // source: src/agent-mission/mission-out.ts worker startup bound; let the unrelated worker reach the server before cleanup.
    await Promise.race([thirdArrived, Bun.sleep(15_000).then(() => { throw new Error('unrelated worker did not reach the brain server'); })]);
    const checks: Array<[boolean, string]> = [
      [independent.every(run => run.exitCode === 0 && run.result.status === 'running')
        && independent[0]!.result.missionId !== independent[1]!.result.missionId
        && live.every(record => record?.status === 'running' && !!record.workerStartedAt && !!record.workerPid
          && arrivals.has(record.missionId) && store.read(record.missionId)?.status === 'running')
        && duplicate.exitCode === 1 && duplicate.result.refused === true
        && duplicate.result.missionId === independent[0]!.result.missionId
        && duplicate.result.reason === 'A mission with this goal is already running',
        'C1: both repository workers run while the same task is refused as a duplicate'],
      [independent.every(run => run.exitCode === 0 && run.result.status === 'running')
        && independent[0]!.result.missionId !== independent[1]!.result.missionId,
        'C1: identical file prompts run independently in different working directories'],
      [duplicate.exitCode === 1 && duplicate.result.refused === true
        && duplicate.result.missionId === independent[0]!.result.missionId
        && duplicate.result.reason === 'A mission with this goal is already running',
        'C1: identical submission in the same working directory is refused'],
      [unrelatedInput.exitCode === 0 && unrelatedInput.result.status === 'running',
        'C2: a different prompt in the same working directory keeps its prior running result'],
      [live.every(record => record?.status === 'running' && !!record.workerStartedAt && !!record.workerPid && arrivals.has(record.missionId))
        && independent.every(run => Number.isFinite(run.wallMs)) && Number.isFinite(duplicate.wallMs),
        'E1: both real workers reached the waiting server before the duplicate submission'],
      [live.every(record => record?.status === 'running' && store.read(record.missionId)?.status === 'running'),
        'C1: both workers remain running when the duplicate is refused'],
    ];
    ctx.recorder.event('mission-dedup-real-server', {
      independent: independent.map(run => ({ exitCode: run.exitCode, missionId: run.result.missionId, status: run.result.status, wallMs: run.wallMs })),
      duplicate: { exitCode: duplicate.exitCode, refused: duplicate.result.refused, reason: duplicate.result.reason, wallMs: duplicate.wallMs },
      unrelatedInput: { exitCode: unrelatedInput.exitCode, status: unrelatedInput.result.status, wallMs: unrelatedInput.wallMs },
    });
    const failed = checks.find(([ok]) => !ok);
    if (failed) {
      const detail = JSON.stringify({
        independent: independent.map(run => ({ exitCode: run.exitCode, result: run.result, stderr: run.stderr, wallMs: run.wallMs })),
        duplicate: { exitCode: duplicate.exitCode, result: duplicate.result, stderr: duplicate.stderr, wallMs: duplicate.wallMs },
        unrelatedInput: { exitCode: unrelatedInput.exitCode, result: unrelatedInput.result, stderr: unrelatedInput.stderr, wallMs: unrelatedInput.wallMs },
      });
      return simWorldFailure(`literal check failed: ${failed[1]} ${detail}`, failed[1]);
    }
    release();
    const launched = [...independent, unrelatedInput];
    // source: src/agent-mission/mission-out.ts worker startup bound; wait for the real workers to persist their completion.
    const until = Date.now() + 15_000;
    while (Date.now() < until && launched.some(run => store.read(String(run.result.missionId))?.status === 'running')) {
      // source: src/agent-mission/mission-out.ts worker startup polling; workers persist asynchronously after the server releases responses.
      await Bun.sleep(50);
    }
    const completed = launched.every(run => store.read(String(run.result.missionId))?.status === 'completed');
    const outputs = [join(repositoryA, 'repository-a.md'), join(repositoryB, 'repository-b.md'), join(repositoryA, 'different.md')];
    const written = outputs.every(path => existsSync(path) && readFileSync(path, 'utf8').trim() === 'finished');
    const retry = await runMission(repositoryA, samePrompt, 'after-completion.md');
    if (!(completed && written && retry.exitCode === 0 && retry.result.status === 'running'
      && retry.result.missionId !== independent[0]!.result.missionId)) {
      return simWorldFailure(`E1: completed work allows the same task again and preserves different tasks: ${JSON.stringify({ completed, written, retry, statuses: launched.map(run => store.read(String(run.result.missionId))?.status) })}`);
    }
    if (!(independent.every(run => run.exitCode === 0 && run.result.status === 'running')
      && duplicate.exitCode === 1 && duplicate.result.refused === true && completed && written
      && unrelatedInput.exitCode === 0 && retry.exitCode === 0 && retry.result.status === 'running')) {
      return simWorldFailure('U1: shipped CLI launches and completes both repositories, rejects a duplicate, and accepts unrelated and completed work');
    }
    return { ok: true };
    } finally {
      release();
      server.stop();
    }
  },
}];
