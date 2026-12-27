// CORE-FINDINGS-OTHER-6 — the Grok mock is a CLI: it reads stdin's output directive and writes that path.
// The shipped mission command and worker are real; only the child process, login, and clock are simulated.
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Command } from 'commander';
import type { spawn } from 'node:child_process';
import { createMissionOutStore, createProcessAgentRunner, registerMissionOutCommand, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Launch = { command: string; stdin: string };

function stdinCliSpawn(launches: Launch[], answer: string): typeof spawn {
  return ((command: string) => {
    const stdout = new PassThrough(), stderr = new PassThrough(), stdin = new PassThrough();
    const launch: Launch = { command, stdin: '' };
    launches.push(launch);
    stdin.setEncoding('utf8');
    stdin.on('data', (chunk: string) => { launch.stdin += chunk; });
    const child = Object.assign(new EventEmitter(), { stdout, stderr, stdin, pid: 4343 });
    stdin.on('end', () => queueMicrotask(() => {
      // This is the mock CLI's only completion mechanism. It does not know the
      // mission record or its outputPath; it follows the instruction on stdin.
      const path = launch.stdin.match(/Write the final answer to the requested output file:\s*([^\n]+)/)?.[1]?.trim();
      if (path) writeFileSync(path, answer);
      stdout.write('{"type":"result","subtype":"success"}\n');
      child.emit('close', 0);
    }));
    return child;
  }) as unknown as typeof spawn;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-OTHER-6',
  title: 'Grok completion follows stdin output instructions through the mission entry point',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'core-findings-other-6');
    const home = join(root, 'home');
    mkdirSync(join(home, '.grok'), { recursive: true });
    writeFileSync(join(home, '.grok', 'auth.json'), '{"sim":{"present":true}}');
    const env = { HOME: home, PATH: '/bin', XAI_API_KEY: 'must-not-reach-child' };
    const launches: Launch[] = [];
    const entryRoot = join(root, 'entry');
    mkdirSync(entryRoot, { recursive: true });
    const store = createMissionOutStore(entryRoot);
    const savedCwd = process.cwd(), savedEnv = { ...process.env }, savedExitCode = process.exitCode;
    let output = '';
    let pending: Promise<void> | undefined;
    try {
      process.chdir(entryRoot);
      process.env.ELANOUS_STATE_DIR = entryRoot;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      process.env.ELANOUS_HQ_ROOT = entryRoot;
      process.env.HOME = home;
      const cli = new Command();
      registerMissionOutCommand(cli, {
        stateRoot: () => entryRoot,
        bodyReady: async () => ({ ok: true }),
        startWorker: (stateRoot, missionId) => {
          const record = store.read(missionId);
          if (!record) throw new Error('mission entry did not persist its record');
          pending = runMissionOutWorker(stateRoot, missionId,
            createProcessAgentRunner(stateRoot, stdinCliSpawn(launches, 'answer from stdin CLI'), env));
          return process.pid;
        },
        write: text => { output += text; },
      });
      await cli.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'grok', '--prompt', 'Answer the question.', '--out', join(entryRoot, 'answer.md'), '--json']);
      if (!pending) return simWorldFailure('shipped entry did not start the worker', output);
      await pending;
      const launched = JSON.parse(output) as { missionId?: string; status?: string; body?: string };
      const id = launched.missionId;
      if (!id || launched.status !== 'running' || launched.body !== 'grok') return simWorldFailure('entry launch contract', JSON.stringify(launched));
      const finished = store.read(id);
      const finalReplies = store.replies(id).filter(reply => reply.done);
      const artifact = readFileSync(join(entryRoot, 'answer.md'), 'utf8');
      let statusOutput = '';
      const statusCli = new Command();
      registerMissionOutCommand(statusCli, { stateRoot: () => entryRoot, write: text => { statusOutput += text; } });
      await statusCli.parseAsync(['node', 'eln', 'mission', 'status', id!, '--json']);
      const visibleStatus = JSON.parse(statusOutput) as { status?: string; result?: string };
      const statusOut = { storeStatus: finished?.status, cliStatus: visibleStatus.status, result: finished?.result, artifact, finalReplies: finalReplies.length };
      // C1: independent literal checks of mission status, result, and published artifact.
      if (visibleStatus.status !== 'done' || finished?.status !== 'completed') return simWorldFailure('mission status must be completed', JSON.stringify(statusOut));
      if (finished.result !== 'answer from stdin CLI') return simWorldFailure('mission result must come from the instructed CLI path', JSON.stringify(statusOut));
      if (artifact !== 'answer from stdin CLI') return simWorldFailure('published artifact must equal the CLI answer', JSON.stringify(statusOut));
      if (finalReplies.length !== 1 || finalReplies[0]?.text !== 'answer from stdin CLI') return simWorldFailure('mission status must have one final reply', JSON.stringify(statusOut));
      if (launches.length !== 1 || launches[0]?.command !== 'grok' || launches[0]?.stdin.includes('must-not-reach-child')) return simWorldFailure('Grok child boundary', JSON.stringify(launches));

      // A broken prompt-to-file instruction cannot be a completion: the runner is
      // given a malformed prompt and the real worker must fail closed without an artifact.
      const brokenOut = join(entryRoot, 'broken.md');
      const broken = store.create({ agent: 'grok', prompt: 'broken instruction', cwd: entryRoot, outputPath: `${brokenOut}.tmp`, targetOutputPath: brokenOut });
      await runMissionOutWorker(entryRoot, broken.missionId, async record => {
        return createProcessAgentRunner(entryRoot, stdinCliSpawn([], 'should not publish'), env)(record, 'Write the answer somewhere, but omit the required output path.');
      });
      const brokenState = store.read(broken.missionId);
      if (brokenState?.status !== 'failed') return simWorldFailure('broken prompt-to-file instruction must fail verification', JSON.stringify(brokenState));
      ctx.recorder.event('core-findings-other-6.check', { status: 'completed', artifact: 'answer from stdin CLI', brokenStatus: brokenState.status, seed: ctx.seed });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: launches.length, costUsd: 0, timeMs: 1 });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'CORE-FINDINGS-OTHER-6 scene threw');
    } finally {
      try { if (pending) await pending; } finally {
        process.chdir(savedCwd);
        for (const key of Object.keys(process.env)) delete process.env[key];
        Object.assign(process.env, savedEnv);
        process.exitCode = savedExitCode;
      }
    }
  },
}];
