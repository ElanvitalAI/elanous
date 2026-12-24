// Done-when: eln-model child argv is `agent --json` followed by the unchanged goal, without root-only provider/model flags.
// Done-when: the child receives the selected model as ELANOUS_LLM_MODEL in its actual process environment.
// Done-when: the model and goal remain distinct when a second model is selected.
// Done-when: invalid model IDs are refused before spawn; synthetic provider rejections after spawn never become done.
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { streamOpenAIEvents } from '../../../llm.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

type Seed = { id: string; model: string; goal: string; expectedEnv: string; expectedSpawn: boolean; expectedStatus?: number; expectedRefusal?: string };
export const loadModelArgvSeeds = (): Seed[] => (Bun.YAML.parse(readFileSync(new URL('../../worlds/packs/fleet/child-harness-eln-model-argv.yaml', import.meta.url), 'utf8')) as { modelArgvCases: Seed[] }).modelArgvCases;


export async function runModelArgvSeeds(ctx: SimWorldScenarioContext, seeds: Seed[]): Promise<SimWorldScenarioOutcome> {
    const [alpha, beta, edge] = seeds;
    if (!alpha || !beta || !edge || !alpha.expectedSpawn || !beta.expectedSpawn || !edge.expectedSpawn || !edge.expectedStatus || !edge.expectedRefusal || !edge.expectedEnv) return { ok: false, diff: 'invalid model argv pack seeds', reason: 'invalid model argv pack seeds' };
    const starts: { argv: string[]; model: string | undefined }[] = [];
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    const driver = createChildHarnessFleetDriver({
      git: (_cwd, args) => {
        if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args[4]!, { recursive: true });
        return args[0] === 'rev-parse' ? 'base0\n' : '';
      },
      start: (argv, _cwd, env) => {
        starts.push({ argv: [...argv], model: env.ELANOUS_LLM_MODEL });
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from(JSON.stringify({ sessionId: 's1', reply: 'CHILD_HARNESS_END blocked simulated' }) + '\n'));
          child.emit('close', 0);
        }, 0);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
    });
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const launches: typeof starts = [];
    for (const seed of [alpha, beta]) {
      ctx.recorder.step(`spawn:${seed.model}`);
      const before = starts.length;
      const spawned = await driver.spawn({ owner: 'sim', goal: seed.goal, params: { repo, runtime: 'eln-model', model: seed.model } }, policy, () => {});
      launches.push(starts[before]!);
      // Drain continuations before attributing any later start to the refused request.
      await driver.cleanup!(spawned.ref, policy);
    }
    ctx.recorder.event('child-harness.starts', { starts: launches });
    const first = launches[0]; const second = launches[1];
    // the fleet appends the verify_how block to the goal text — the goal the child sees starts with the requested goal
    const argvTail = (s: { argv: string[] } | undefined) => s ? [s.argv.slice(-3)[0], s.argv.slice(-3)[1], s.argv.slice(-3)[2] ?? ''] : [];
    const goalOk = (s: { argv: string[] } | undefined, goal: string) => {
      const tail = argvTail(s);
      return tail[0] === 'agent' && tail[1] === '--json' && (tail[2] ?? '').startsWith(goal);
    };
    if (!first || !goalOk(first, alpha.goal) || first.argv.includes('--provider') || first.argv.includes('--model')) {
      return { ok: false, diff: 'eln-model child argv still contains root-only provider/model flags', reason: 'eln-model child argv still contains root-only provider/model flags' };
    }
    if (first.model !== alpha.expectedEnv) return { ok: false, diff: 'selected model is not passed in ELANOUS_LLM_MODEL', reason: 'selected model is not passed in ELANOUS_LLM_MODEL' };
    if (!second || second.model !== beta.expectedEnv || !goalOk(second, beta.goal) || second.argv.includes('--provider') || second.argv.includes('--model')) {
      return { ok: false, diff: 'second selected model or unchanged goal is not passed correctly', reason: 'second selected model or unchanged goal is not passed correctly' };
    }
    // provider-rejection edge: a model id that is not the shape the fleet accepts (spaces) is refused before any child starts
    ctx.recorder.step('spawn:provider-rejection');
    const edgeDir = mkdtempSync(join(tmpdir(), 'eln-model-argv-edge-'));
    let refusedLine: string | null = null;
    try {
      const edgeStore = new WorkerRegistryStore(join(edgeDir, 'registry.sqlite'));
      try {
        const edgeFleet = createWorkerFleet({ store: edgeStore, drivers: [driver] });
        const startsBeforeRefusal = starts.length;
        const refused = await edgeFleet.spawn({ target: 'child-harness', owner: 'sim-edge', goal: 'fix the widget',
          params: { repo, runtime: 'eln-model', model: 'not a model!' } });
        if (refused.ok) return { ok: false, diff: 'provider rejection edge: a bad model id started a child', reason: 'provider rejection edge: a bad model id started a child' };
        refusedLine = refused.ok === false && 'refused' in refused ? refused.refused : null;
        if (starts.length !== startsBeforeRefusal) return { ok: false, diff: 'provider rejection edge: a refused spawn still started a child process', reason: 'provider rejection edge: a refused spawn still started a child process' };
      } finally { edgeStore.close(); }
    } finally { rmSync(edgeDir, { recursive: true, force: true }); }
    ctx.recorder.event('child-harness.provider-rejection', { refused: refusedLine });
    if (!refusedLine || !refusedLine.includes('is not a model id')) {
      return { ok: false, diff: 'provider rejection edge: the refusal line does not name the bad model id', reason: 'provider rejection edge: the refusal line does not name the bad model id' };
    }
    // A syntactically valid model reaches the provider. These are synthetic responses, not live provider calls.
    for (const fixture of [
      { name: 'unknown-model', reply: edge.expectedRefusal, status: edge.expectedStatus },
      { name: 'unauthorized', reply: 'provider rejected authentication', status: 401 },
      { name: 'rate-limited', reply: 'provider rejected rate limit', status: 429 },
    ]) {
      const attempts: { argv: string[]; model: string | undefined }[] = [];
      const received: string[] = [];
      const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
        received.push((await req.json() as { model: string }).model);
        return new Response(JSON.stringify({ error: { message: fixture.reply } }), { status: fixture.status, headers: { 'content-type': 'application/json' } });
      } });
      let providerError = '';
      const rejectingDriver = createChildHarnessFleetDriver({
        git: (_cwd, args) => {
          if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args[4]!, { recursive: true });
          return args[0] === 'rev-parse' ? 'base0\n' : '';
        },
        start: (argv, _cwd, env) => {
          attempts.push({ argv: [...argv], model: env.ELANOUS_LLM_MODEL });
          const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
          child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
          // Simulated process bridge; the HTTP client below is the actual shipped provider implementation.
          setTimeout(async () => {
            try {
              for await (const _ of streamOpenAIEvents(`http://127.0.0.1:${server.port}/chat/completions`, undefined, { model: env.ELANOUS_LLM_MODEL, messages: [] }, undefined, undefined, undefined, false, 1000, 'error', true)) {}
              child.emit('close', 0);
            } catch (err) {
              providerError = String(err);
              child.stderr.emit('data', Buffer.from(providerError));
              child.emit('close', 1);
            }
          }, 0);
          return child as unknown as ChildProcess;
        },
        rssBytes: () => null,
      });
      const model = fixture.name === 'unknown-model' ? edge.model : `synthetic-${fixture.name}`;
      const goal = fixture.name === 'unknown-model' ? edge.goal : 'fix the widget';
      const spawned = await rejectingDriver.spawn({ owner: 'sim', goal,
        params: { repo, runtime: 'eln-model', model, budget: JSON.stringify({ turns: 1 }) } }, policy, () => {});
      for (let i = 0; i < 100 && !rejectingDriver.end(spawned.ref); i++) await new Promise((resolve) => setTimeout(resolve, 10));
      const end = rejectingDriver.end(spawned.ref);
      server.stop(true);
      ctx.recorder.event('child-harness.synthetic-provider-rejection', {
        seed: ctx.seed, fixture: fixture.name, status: fixture.status, providerError, received, attempts, end,
      });
      if (attempts.length !== 1 || attempts[0]?.model !== model || !goalOk(attempts[0], goal) || received.length !== 1 || received[0] !== model || !providerError.includes(String(fixture.status)) || !providerError.includes(fixture.reply) || (fixture.name === 'unknown-model' && attempts[0]?.model !== edge.expectedEnv) || !end || end.state === 'done') {
        return { ok: false, diff: `synthetic provider rejection ${fixture.name} was not observed as incomplete`, reason: 'provider rejection accepted as success' };
      }
    }
    return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-ELN-MODEL-ARGV',
  title: 'Child harness eln-model passes its model through environment without root-only flags',
  run: (ctx) => runModelArgvSeeds(ctx, loadModelArgvSeeds()),
}];
