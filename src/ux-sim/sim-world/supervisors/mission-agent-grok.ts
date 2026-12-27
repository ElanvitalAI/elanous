// MISSION-AGENT-GROK — `eln mission run --agent grok` drives the real Grok Build CLI on the subscription login.
// S: mission --agent took codex|claude|agy|acp-hq-relay; grok existed only as a PTY backend, so graphs/contracts/hetero-body.yaml's
//    `grok: mission` door pointed at a body the mission worker could not start.
// Q: does a grok mission (1) refuse before spawn when the host has no `grok login`, (2) start `grok -p … --always-approve` with the
//    prompt on stdin, the xAI API-key door shut (keys scrubbed · GROK_DISABLE_API_KEY_AUTH=1), and (3) finish through the SAME
//    store contract (status completed · one final reply · tried row) as codex/claude?
// REAL path: createProcessAgentRunner + runMissionOutWorker over a scripted child process in ctx.universeRoot. Usage caps are a
//    separate cell (HETERO-BODY-DOOR-GROK-SUBAGENT) and are not read here. The mutation is run against the source (see expect reason).
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Command } from 'commander';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createMissionOutStore, createProcessAgentRunner, GROK_MISSION_ARGS, registerMissionOutCommand, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { missionBodyReady, nextMissionBody } from '../../../agent-mission/mission-body.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';
import { compareMissionContracts } from './mission-agent-grok-contract.js';

interface Launch { command: string; args: readonly string[]; env: NodeJS.ProcessEnv; stdin: string }

function scriptedSpawn(launches: Launch[], answer?: (launch: Launch) => string | undefined): typeof spawn {
  return ((command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => {
    const stdout = new PassThrough(); const stderr = new PassThrough();
    const launch: Launch = { command, args, env: (options.env ?? {}) as NodeJS.ProcessEnv, stdin: '' };
    launches.push(launch);
    const stdin = new PassThrough();
    stdin.setEncoding('utf8'); stdin.on('data', (c: string) => { launch.stdin += c; });
    const child = Object.assign(new EventEmitter(), { stdout, stderr, stdin, pid: 4242 });
    stdin.on('end', () => queueMicrotask(() => {
      // The mock is a CLI, not a worker callback: it reads the instruction sent on stdin,
      // extracts the requested path, and writes its answer there.
      const instruction = launch.stdin.match(/Write the final answer to the requested output file:\s*(.+)/)?.[1]?.trim();
      const result = instruction && answer?.(launch);
      if (instruction && result !== undefined) writeFileSync(instruction, result);
      stdout.write('{"type":"result","subtype":"success"}\n'); child.emit('close', 0);
    }));
    return child;
  }) as unknown as typeof spawn;
}

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => simWorldFailure(typeof diff === 'string' ? diff : JSON.stringify(diff), reason);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-AGENT-GROK',
  title: 'A grok mission needs the host subscription login, never an xAI API key, and ends through the same mission store contract',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'mission-agent-grok');
      const store = createMissionOutStore(root);
      const out = join(root, 'out.tmp');
      const mk = () => store.create({ agent: 'grok', prompt: 'say hi', cwd: root, outputPath: out, targetOutputPath: join(root, 'out.md') });
      const ambient = { PATH: '/bin', XAI_API_KEY: 'sim-xai-key', GROK_API_KEY: 'sim-grok-key', GROK_CODE_XAI_API_KEY: 'sim-code-key' };

      // 1. no `grok login` on the host → refused before any spawn (an ambient API key is not a login)
      const launches: Launch[] = [];
      const rec = mk();
      try { await createProcessAgentRunner(root, scriptedSpawn(launches), { ...ambient, HOME: join(root, 'no-login') })(rec, 'p'); return fail('grok started without a subscription login', 'spawned'); }
      catch (error) { if (!(error instanceof Error) || !/no native grok subscription login/.test(error.message)) return fail('missing login must be a clear refusal', String(error)); }
      if (launches.length) return fail('a refused grok mission must not spawn', launches.length);

      // 2. native login → `grok -p` headless, prompt on stdin, no API-key door
      const home = join(root, 'home'); mkdirSync(join(home, '.grok'), { recursive: true });
      writeFileSync(join(home, '.grok', 'auth.json'), JSON.stringify({ 'https://auth.x.ai::sim': { present: true } }), { mode: 0o600 });
      const baseEnv = { ...ambient, HOME: home };
      const result = await createProcessAgentRunner(root, scriptedSpawn(launches), baseEnv)(rec, `say hi\nWrite the final answer to the requested output file: ${rec.outputPath}`);
      const [launch] = launches;
      if (!launch || launch.command !== 'grok') return fail('the mission body is the grok CLI', launch?.command);
      if (JSON.stringify(launch.args) !== JSON.stringify(['-p', '--output-format', 'stream-json', '--always-approve']) || JSON.stringify(GROK_MISSION_ARGS) !== JSON.stringify(launch.args))
        return fail('grok runs headless single-turn stream-json with tools approved', launch.args);
      if (launch.stdin !== `say hi\nWrite the final answer to the requested output file: ${rec.outputPath}\nUse $TMPDIR for all temporary working copies. It is removed on exit.`)
        return fail('the prompt and scratch instruction arrive on stdin, not argv', launch.stdin);
      for (const key of ['XAI_API_KEY', 'GROK_API_KEY', 'GROK_CODE_XAI_API_KEY'])
        if (launch.env[key] !== undefined) return fail('an xAI API key reached the grok child', key);
      if (launch.env.GROK_DISABLE_API_KEY_AUTH !== '1') return fail('API-key auth must be disabled in the child', launch.env.GROK_DISABLE_API_KEY_AUTH);
      if (launch.env.HOME !== home) return fail('the child keeps the host HOME (the login lives there)', launch.env.HOME);
      if (result.code !== 0) return fail('a clean grok run exits 0', result.code);

      // 3. usage cap exclusion (E1) + within-cap selection & worker completion (U1)
      const binDir = join(root, 'bin');
      mkdirSync(binDir, { recursive: true });
      writeFileSync(join(binDir, 'grok'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const readyEnv = { ...baseEnv, PATH: `${binDir}:${baseEnv.PATH}` };
      const statusDir = join(root, 'status');
      mkdirSync(statusDir, { recursive: true });
      const writeUsage = (grokUsed: number) => writeFileSync(join(statusDir, 'llm-usage.json'), JSON.stringify({
        ts: Date.now(),
        accounts: [
          { provider: 'grok', account: 'default', usedPercent: grokUsed, status: 'ok' },
          { provider: 'agy', account: 'default', usedPercent: 10, status: 'ok' },
        ],
      }));
      const prevStateDir = process.env.ELANOUS_STATE_DIR;
      const prevStateDirSource = process.env.ELANOUS_STATE_DIR_SOURCE;
      process.env.ELANOUS_STATE_DIR = root;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      let pickedAgent: 'grok' | 'claude' | 'codex' | 'agy' | 'subagent' | 'acp-hq-relay' = 'grok';
      try {
        const chain = [
          { id: 'mission-grok', provider: 'grok', model: 'grok', signin: null, accounts: ['default'], billing: 'subscription' as const },
          { id: 'mission-agy', provider: 'agy', model: 'gemini', signin: null, accounts: ['default'], billing: 'subscription' as const },
        ];
        const checkReady = async (b: { agent: string }) => b.agent === 'grok' ? missionBodyReady(root, { agent: 'grok' }, readyEnv) : { ok: true as const };
        writeUsage(95);
        const overCap = await nextMissionBody(root, [], { env: readyEnv, chain, ready: checkReady });
        if (!overCap.ok || overCap.body.agent !== 'agy')
          return fail('over-cap grok must not be selected', `over-cap selection is wrong: expected agy, observed ${overCap.ok ? overCap.body.agent : 'refused'}`);
        if (!overCap.ok || overCap.body.agent !== 'agy') {
          return fail('grok over usage cap must be excluded from mission selection', overCap);
        }
        const grokOnlyOverCap = await nextMissionBody(root, [], { env: readyEnv, chain: [chain[0]!], ready: checkReady });
        if (grokOnlyOverCap.ok)
          return fail('over-cap grok must be refused without alternatives', `over-cap selection is wrong: expected refusal, observed ${grokOnlyOverCap.body.agent}`);
        if (grokOnlyOverCap.ok) {
          return fail('grok over usage cap must be refused when no other body exists', grokOnlyOverCap);
        }
        writeUsage(10);
        const underCap = await nextMissionBody(root, [], { env: readyEnv, chain: [chain[0]!], ready: checkReady });
        if (!underCap.ok || underCap.body.agent !== 'grok') {
          return fail('grok within usage cap must be selected for mission execution', underCap);
        }
        pickedAgent = underCap.body.agent;
      } finally {
        if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevStateDir;
        if (prevStateDirSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
        else process.env.ELANOUS_STATE_DIR_SOURCE = prevStateDirSource;
      }

      const job = store.create({ agent: pickedAgent, prompt: 'say hi', cwd: root, outputPath: join(root, 'job.tmp'), targetOutputPath: join(root, 'job.md') });
      const runner = createProcessAgentRunner(root, scriptedSpawn([], () => 'hi from grok'), baseEnv);
      await runMissionOutWorker(root, job.missionId, runner, { bodyOrder: () => [pickedAgent] });
      const done = store.read(job.missionId);
      if (done?.status !== 'completed') return fail('grok must complete', `grok mission status is wrong: expected completed, observed ${done?.status ?? 'missing'}`);
      if (done?.status !== 'completed') return fail('the grok mission completes', done?.status);
      const finals = store.replies(job.missionId).filter(e => e.done);
      if (finals.length === 1 && done.result !== finals[0]!.text)
        return fail('grok stored result must match the final reply', `grok stored result differs from final reply: expected ${JSON.stringify(finals[0]!.text)}, observed ${JSON.stringify(done.result)}`);
      if (finals.length !== 1 || finals[0]!.text !== 'hi from grok') return fail('one final reply carrying the answer', finals.map(f => f.text));
      const published = readFileSync(done.targetOutputPath, 'utf8');
      if (done.result !== published) return fail('grok stored result must match published output', `grok stored result differs from published output: expected ${JSON.stringify(published)}, observed ${JSON.stringify(done.result)}`);
      if (!done.tried?.some(t => t.body === 'grok' && t.class === 'completed')) return fail('the try ledger names the grok body', done.tried);
      const contractFailure = await compareMissionContracts(root, done);
      if (contractFailure) return fail('mission contracts must match across all bodies', contractFailure);
      // Exercise the shipped CLI command too. The external child is synthetic; the
      // entry creates the record and the real worker publishes the result.
      const entryRoot = join(root, 'entry');
      mkdirSync(entryRoot, { recursive: true });
      const entryStore = createMissionOutStore(entryRoot);
      const savedCwd = process.cwd(), savedEnv = { ...process.env }, savedExitCode = process.exitCode;
      let pending: Promise<void> | undefined;
      try {
        process.chdir(entryRoot);
        process.env.ELANOUS_STATE_DIR = entryRoot;
        process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
        process.env.ELANOUS_HQ_ROOT = entryRoot;
        process.env.HOME = home;
        delete process.env.ELANOUS_BODY_SEATS;
        delete process.env.ELANOUS_NEXUS_URL;
        let output = '', errors = '';
        const entryLaunches: Launch[] = [];
        const cli = new Command();
        registerMissionOutCommand(cli, {
          stateRoot: () => entryRoot,
          bodyReady: body => missionBodyReady(entryRoot, body, readyEnv),
          startWorker: (stateRoot, id) => {
            const record = entryStore.read(id);
            if (!record) throw new Error('entry did not persist the mission');
            const external = scriptedSpawn(entryLaunches, () => 'entry answer');
            pending = runMissionOutWorker(stateRoot, id, createProcessAgentRunner(stateRoot, external, baseEnv));
            return process.pid;
          },
          write: text => { output += text; }, error: text => { errors += text; },
        });
        await cli.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'grok', '--prompt', 'Answer this question.', '--out', join(entryRoot, 'answer.md'), '--deliverable', 'document', '--json']);
        if (!pending) return fail('the shipped mission entry must start a worker', { output, errors });
        await pending;
        const launched = JSON.parse(output) as { missionId?: string; body?: string; status?: string };
        const id = launched.missionId;
        if (!id || launched.body !== 'grok' || launched.status !== 'running') return fail('the entry records the requested Grok mission ID', launched);
        const finished = entryStore.read(id), entryFinals = entryStore.replies(id).filter(reply => reply.done);
        const published = readFileSync(join(entryRoot, 'answer.md'), 'utf8');
        if (finished?.status !== 'completed' || finished.result !== 'entry answer' || published !== 'entry answer' || entryFinals.length !== 1 || entryFinals[0]?.text !== 'entry answer' || entryFinals[0]?.missionId !== id)
          return fail('the entry mission has one completed answer and recorded run ID', { id, finished, entryFinals, published });
        if (entryLaunches.length !== 1 || entryLaunches[0]?.command !== 'grok' || finished.tried?.length !== 1 || finished.tried[0]?.body !== 'grok' || finished.tried[0]?.class !== 'completed')
          return fail('the entry mission runs Grok once without a shadow body', { entryLaunches, tried: finished.tried });
      } finally {
        try { if (pending) await pending; } finally {
          process.chdir(savedCwd);
          for (const key of Object.keys(process.env)) delete process.env[key];
          Object.assign(process.env, savedEnv);
          process.exitCode = savedExitCode;
        }
      }

      // 4. no shadow: a grok mission whose login is rejected FAILS on grok — it never finishes by swapping to codex/claude
      const bad = store.create({ agent: 'grok', prompt: 'say hi', cwd: root, outputPath: join(root, 'bad.tmp'), targetOutputPath: join(root, 'bad.md') });
      const ran: string[] = [];
      await runMissionOutWorker(root, bad.missionId, async (r) => { ran.push(r.agent); return { code: 1, stderr: 'Error: Not signed in. To authenticate without a browser, run: grok login --device-code', turns: 0 }; });
      const failed = store.read(bad.missionId);
      if (failed?.status !== 'failed') return fail('a rejected grok login fails the mission', failed?.status);
      if (ran.join() !== 'grok' || failed.tried?.length !== 1 || failed.tried[0]!.body !== 'grok' || failed.tried[0]!.class !== 'auth')
        return fail('a grok mission never swaps onto another body', { ran, tried: failed.tried });
      if (store.replies(bad.missionId).some(e => e.done)) return fail('a failed grok mission posts no final answer', '');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error), 'grok mission scene threw'); }
  },
}];
