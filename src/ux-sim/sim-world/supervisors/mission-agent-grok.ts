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
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createMissionOutStore, createProcessAgentRunner, GROK_MISSION_ARGS, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

interface Launch { command: string; args: readonly string[]; env: NodeJS.ProcessEnv; stdin: string }

function scriptedSpawn(launches: Launch[], afterStart?: () => void): typeof spawn {
  return ((command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => {
    const stdout = new PassThrough(); const stderr = new PassThrough();
    const launch: Launch = { command, args, env: (options.env ?? {}) as NodeJS.ProcessEnv, stdin: '' };
    launches.push(launch);
    const stdin = new PassThrough();
    stdin.setEncoding('utf8'); stdin.on('data', (c: string) => { launch.stdin += c; });
    const child = Object.assign(new EventEmitter(), { stdout, stderr, stdin, pid: 4242 });
    stdin.on('end', () => queueMicrotask(() => { afterStart?.(); stdout.write('{"type":"result","subtype":"success"}\n'); child.emit('close', 0); }));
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
      const result = await createProcessAgentRunner(root, scriptedSpawn(launches), baseEnv)(rec, 'say hi');
      const [launch] = launches;
      if (!launch || launch.command !== 'grok') return fail('the mission body is the grok CLI', launch?.command);
      if (JSON.stringify(launch.args) !== JSON.stringify(['-p', '--output-format', 'stream-json', '--always-approve']) || JSON.stringify(GROK_MISSION_ARGS) !== JSON.stringify(launch.args))
        return fail('grok runs headless single-turn stream-json with tools approved', launch.args);
      if (launch.stdin !== 'say hi\nUse $TMPDIR for all temporary working copies. It is removed on exit.')
        return fail('the prompt and scratch instruction arrive on stdin, not argv', launch.stdin);
      for (const key of ['XAI_API_KEY', 'GROK_API_KEY', 'GROK_CODE_XAI_API_KEY'])
        if (launch.env[key] !== undefined) return fail('an xAI API key reached the grok child', key);
      if (launch.env.GROK_DISABLE_API_KEY_AUTH !== '1') return fail('API-key auth must be disabled in the child', launch.env.GROK_DISABLE_API_KEY_AUTH);
      if (launch.env.HOME !== home) return fail('the child keeps the host HOME (the login lives there)', launch.env.HOME);
      if (result.code !== 0) return fail('a clean grok run exits 0', result.code);

      // 3. the worker finishes it through the same store contract as codex/claude
      const job = store.create({ agent: 'grok', prompt: 'say hi', cwd: root, outputPath: join(root, 'job.tmp'), targetOutputPath: join(root, 'job.md') });
      const runner = createProcessAgentRunner(root, scriptedSpawn([], () => writeFileSync(job.outputPath, 'hi from grok')), baseEnv);
      await runMissionOutWorker(root, job.missionId, runner, { bodyOrder: () => ['grok'] });
      const done = store.read(job.missionId);
      if (done?.status !== 'completed') return fail('the grok mission completes', done?.status);
      const finals = store.replies(job.missionId).filter(e => e.done);
      if (finals.length !== 1 || finals[0]!.text !== 'hi from grok') return fail('one final reply carrying the answer', finals.map(f => f.text));
      if (!done.tried?.some(t => t.body === 'grok' && t.class === 'completed')) return fail('the try ledger names the grok body', done.tried);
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
