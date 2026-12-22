// MISSION-RETURN-TO-BODY — a mission ends, a later check is red, and the same session gets the red back. The real CLI, record store,
// worker and process runner run here; the provider process (its first frame, its answer, its exit) and the account facts are synthetic.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { spawn } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Command } from 'commander';
import type { LiveCodexHomePorts } from '../../../agent-mission/codex-cli-home.js';
import { continueMismatch, continueRefusal } from '../../../agent-mission/mission-continue.js';
import { createMissionOutStore, createProcessAgentRunner, registerMissionOutCommand, runMissionOutWorker, type MissionAgent } from '../../../agent-mission/mission-out.js';
import type { SimWorldScenario } from '../types.js';

const SESSION = '019f0000-1111-7222-8333-444455556666', RED = 'src/a.test.ts > keeps the order: expected 2, received 1';
// The launch door of an HQ checkout asks every goal for a contract. The red text carries none, so it must be judged by the first goal.
const ref = 'src/ux-sim/sim-world/supervisors/mission-return-to-body.test.ts', proof = { kind: 'test', ref, command: `bun test ${ref}`, status: 'exists' };
const CONTRACT = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'The feature keeps the order', security4: 'none', proof }], edges: [{ id: 'E1', case: 'Empty input', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'one mission', proof: { kind: 'synthetic', ref: `bun test ${ref}`, command: `bun test ${ref}`, status: 'exists' } }],
  proof_budget: { scenes_max: 1, seeds: 1 } };
const GOAL = `Write the whole feature.\n\n## CONTRACT\n\n\`\`\`yaml\n${JSON.stringify(CONTRACT, null, 1)}\n\`\`\`\n`;
interface Spawned { command: string; args: string[]; cwd: string; codexHome?: string; prompt: string }

function world(root: string) {
  const host = join(root, 'host'), work = join(root, 'work'), store = createMissionOutStore(root), spawned: Spawned[] = [];
  mkdirSync(work, { recursive: true });
  mkdirSync(join(root, 'seat-state'), { recursive: true });
  for (const dir of ['.codex', '.codex-team']) {
    mkdirSync(join(host, dir), { recursive: true });
    writeFileSync(join(host, dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'synthetic' } }));
  }
  writeFileSync(join(host, '.claude.json'), JSON.stringify({ oauthAccount: { id: 'synthetic' } }));
  const w = {
    store, spawned, work, host, frame: JSON.stringify({ type: 'thread.started', thread_id: SESSION }) as string,
    pace: { team: 0.2, default: 0.8 } as Record<string, number>, signedIn: ['.codex', '.codex-team'],
    /** The detached worker's job, in this process. */
    async runWorker(id: string) {
      const ports: LiveCodexHomePorts = {
        accounts: () => [{ account: 'team', homes: ['~/.codex-team'] }, { account: 'default', homes: [] }],
        pace: () => Object.fromEntries(Object.entries(w.pace).map(([k, pace]) => [`openai-codex:${k}`, { pace }])),
        hasLogin: home => w.signedIn.some(d => home === join(host, d)), home: () => host,
      };
      const record = store.read(id)!;
      const fake = ((command: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv }) => {
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end(prompt: string) {
          spawned.push({ command, args, cwd: o.cwd, codexHome: o.env.CODEX_HOME, prompt });
          child.stdout.write(`${w.frame}\n`);
          writeFileSync(record.outputPath, 'RESULT: CELL pr=42');
          setTimeout(() => child.emit('close', 0), 5);
        } } });
        return child;
      }) as unknown as typeof spawn;
      await runMissionOutWorker(root, id, createProcessAgentRunner(root, fake, { PATH: '/bin', HOME: host }, ports), { progress: () => null });
      return store.read(id)!;
    },
    async first(agent: MissionAgent = 'codex', prompt = GOAL) {
      const out = join(root, `${crypto.randomUUID()}.md`);
      return w.runWorker(store.create({ agent, prompt, cwd: work, outputPath: `${out}.tmp`, targetOutputPath: out }).missionId);
    },
    /** `eln mission continue`: the refusal, or the started mission's id. */
    async back(id: string): Promise<{ refused?: string; id?: string }> {
      const file = join(root, 'red.md'), here = process.cwd(), code = process.exitCode, hq = process.env.ELANOUS_HQ_ROOT;
      writeFileSync(file, RED);
      let printed = '', started: string | undefined;
      const program = new Command();
      registerMissionOutCommand(program, { stateRoot: () => root, write: t => { printed += t; }, error: () => {}, resolveNexusUrl: () => null, startWorker: (_r, m) => { started = m; return process.pid; } });
      process.env.ELANOUS_HQ_ROOT = root;
      try { await program.parseAsync(['node', 'eln', 'mission', 'continue', id, '--prompt-file', file, '--output-format', 'json']); }
      finally { process.exitCode = code; if (hq === undefined) delete process.env.ELANOUS_HQ_ROOT; else process.env.ELANOUS_HQ_ROOT = hq; }
      assert.equal(process.cwd(), here);
      return started ? { id: started } : { refused: (JSON.parse(printed) as { reason: string }).reason.split(':')[0] };
    },
  };
  return w;
}

const cases: Record<string, { title: string; run(root: string): Promise<void> }> = {
  'MISSION-RETURN-SAME-SESSION': { title: 'A red check goes back into the session, folder and account that wrote the code, with the same approval flags', async run(root) {
    const w = world(root), one = await w.first();
    assert.deepEqual([one.status, one.session], ['completed', { id: SESSION, home: join(w.host, '.codex-team'), account: 'team' }]);
    w.pace = { team: 0.9, default: 0.1 };   // a new mission would now go to the other account
    const next = await w.back(one.missionId), two = await w.runWorker(next.id!);
    const [first, again] = w.spawned;
    assert.deepEqual([two.status, two.continues?.missionId, again!.cwd, again!.codexHome], ['completed', one.missionId, realpathSync(w.work), join(w.host, '.codex-team')]);
    assert.deepEqual(again!.args, [...first!.args.slice(0, -2), two.outputPath, 'resume', SESSION, '-']);
    assert.ok(again!.args.includes('--approve-for-me') && again!.prompt.includes(RED) && !again!.prompt.includes('Write the whole feature.'));
    // the chain goes on from its newest mission only
    assert.equal((await w.back(one.missionId)).refused, 'continue-moved');
    const three = await w.runWorker((await w.back(two.missionId)).id!);
    assert.match(continueRefusal(id => w.store.read(id), one.missionId)!, new RegExp(`^continue-moved: .*${three.missionId}`));
  } },
  'MISSION-RETURN-CLAUDE': { title: 'A claude mission goes on with its own session id', async run(root) {
    const w = world(root);
    w.frame = JSON.stringify({ type: 'system', subtype: 'init', session_id: SESSION });
    const one = await w.first('claude'), two = await w.runWorker((await w.back(one.missionId)).id!);
    assert.deepEqual([two.status, w.spawned[1]!.command, w.spawned[1]!.args], ['completed', 'claude', ['--resume', SESSION, ...w.spawned[0]!.args]]);
  } },
  'MISSION-RETURN-OTHER-ACCOUNT': { title: 'When the account of the session is signed out, no other account starts and the mission says so', async run(root) {
    const w = world(root), one = await w.first();
    w.signedIn = ['.codex'];
    const two = await w.runWorker((await w.back(one.missionId)).id!);
    assert.deepEqual([two.status, w.spawned.length, /continue-other-account/.test(two.error ?? '')], ['failed', 1, true], two.error);
    // it ended before its body opened the session, so the first mission still holds it
    w.signedIn = ['.codex', '.codex-team'];
    const three = await w.runWorker((await w.back(one.missionId)).id!);
    assert.deepEqual([three.status, w.spawned.length, w.spawned[1]!.args.at(-2)], ['completed', 2, SESSION], three.error);
    // its launcher dies right after the new record: the dead record is settled, and the session goes back once more
    const lost = (await w.back(three.missionId)).id!;
    assert.equal((await w.back(three.missionId)).refused, 'continue-moved', 'while its worker lives it holds the session');
    const dead = Bun.spawn(['true']); await dead.exited;
    await w.store.setPids(lost, { workerPid: dead.pid });
    const four = await w.runWorker((await w.back(three.missionId)).id!);
    assert.deepEqual([four.status, w.store.read(lost)!.status, w.spawned.length], ['completed', 'failed', 3], four.error);
    assert.match(continueMismatch(one, root) ?? '', /^continue-other-folder/);
    assert.match(continueMismatch(one, w.work, 'code') ?? '', /^continue-other-output/);
  } },
  'MISSION-RETURN-REFUSED': { title: 'A running mission, one without a session, one whose folder is gone and an unknown id start nothing', async run(root) {
    const w = world(root), out = join(root, 'live.md');
    const live = w.store.create({ agent: 'codex', prompt: 'x', cwd: w.work, outputPath: `${out}.tmp`, targetOutputPath: out });
    assert.equal((await w.back(live.missionId)).refused, 'continue-running');
    w.frame = JSON.stringify({ type: 'thread.started' });
    assert.equal((await w.back((await w.first()).missionId)).refused, 'continue-no-session');
    w.frame = JSON.stringify({ type: 'thread.started', thread_id: SESSION });
    const gone = await w.first();
    // the door is not a way around the contract: a session that started without one takes no second task
    assert.match((await w.back((await w.first('codex', 'No contract here.')).missionId)).refused!, /^PrinciplesRefusedError/);
    rmSync(w.work, { recursive: true });
    assert.equal((await w.back(gone.missionId)).refused, 'continue-folder-gone');
    assert.equal((await w.back(crypto.randomUUID())).refused, 'continue-not-found');
    assert.equal(w.spawned.length, 3);
  } },
};

export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(cases).map(([id, c]) => ({ id, title: c.title, async run(ctx) {
  const root = join(ctx.universeRoot, id);
  mkdirSync(root, { recursive: true });
  try { await c.run(root); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the red check did not go back to its body', diff: String(error).slice(0, 1500) }; }
} }));
