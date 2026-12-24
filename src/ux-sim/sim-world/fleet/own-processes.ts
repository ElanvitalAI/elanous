// S: `sim run` starts a scene in a network sandbox (unshare -rn) on Linux. C: that sandbox lists the processes outside and hides what they work on, so
// the check «nobody works in this folder any more» never says yes, and a scene of a stopped body waits for its whole time. Q: how does it measure there?
// A: the scene runs once more, in a process space of its own inside the sandbox, where every process it sees is one it can read. When that cannot be
// made either, the scene is red: what was not measured is not green.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { folderQuiet } from '../../../worker/spot-checkpoint.js';
import { simWorldFailure, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

type Said = SimWorldScenarioOutcome;
const INSIDE = 'ELANOUS_SIM_OWN_PROCESSES';

/** `body` where the scene can see what every process works on. `file` exports the scene as its first scenario. */
export async function withOwnProcesses(ctx: SimWorldScenarioContext, file: string, body: () => Promise<Said>): Promise<Said> {
  const empty = join(ctx.universeRoot, 'empty'); mkdirSync(empty, { recursive: true });
  if (await folderQuiet(empty, 1)) return body();
  const unmeasured = (why: string): Said => simWorldFailure(`this sandbox hides what other processes work on, and ${why}`, 'not measured');
  if (process.env[INSIDE] || process.platform !== 'linux') return unmeasured('there is no process space of its own');
  const root = join(ctx.universeRoot, 'own'), out = join(root, 'said.json'), log = join(root, 'log'), events = join(root, 'events.jsonl'); mkdirSync(root, { recursive: true });
  const script = join(root, 'inside.ts');
  writeFileSync(script, `import { appendFileSync, writeFileSync } from 'node:fs';
import { simWorldScenarios } from ${JSON.stringify(file)};
const event = (kind, payload) => appendFileSync(${JSON.stringify(events)}, JSON.stringify([kind, payload ?? {}]) + '\\n');
const said = await simWorldScenarios[0].run({ ...${JSON.stringify({ world: ctx.world, scenarioId: ctx.scenarioId, seed: ctx.seed, engine: ctx.engine, universeRoot: join(root, 'universe') })}, recorder: { event, step: event }, random: () => 0.5 }).catch(e => ({ ok: false, diff: String(e?.stack ?? e) }));
writeFileSync(${JSON.stringify(out)}, JSON.stringify(said)); process.exit(0);
`);
  mkdirSync(join(root, 'universe'));
  const code = await new Promise<number | string | null>(done => {
    const child = spawn('unshare', ['-rpf', '--kill-child', '--mount-proc', process.execPath, script], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, [INSIDE]: '1' } });
    for (const s of [child.stdout, child.stderr]) s.on('data', d => appendFileSync(log, String(d)));
    child.on('error', e => done(String(e))).on('close', done);
  });
  if (existsSync(events)) for (const line of readFileSync(events, 'utf8').trim().split('\n').filter(Boolean)) { const [kind, payload] = JSON.parse(line) as [string, Record<string, unknown>]; ctx.recorder.event(kind, payload); }
  if (!existsSync(out)) return unmeasured(`the run in its own process space ended without a word (${code}): ${existsSync(log) ? readFileSync(log, 'utf8').slice(-300) : ''}`);
  return JSON.parse(readFileSync(out, 'utf8')) as Said;
}
