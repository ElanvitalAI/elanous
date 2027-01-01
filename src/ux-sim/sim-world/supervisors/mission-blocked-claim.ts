// MISSION-BLOCKED-IS-A-CLAIM — 12-23: ten of nineteen ended codex missions said `blocked=` for work that was left, and that word was their
// result. The real worker, record store, process runner, judge and git folder run here; the provider process and the account are synthetic.
import assert from 'node:assert/strict';
import { spawnSync, type spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { LiveCodexHomePorts } from '../../../agent-mission/codex-cli-home.js';
import { createMissionOutStore, createProcessAgentRunner, runMissionOutWorker, type MissionAgent } from '../../../agent-mission/mission-out.js';
import { testMissionClaim } from '../../../agent-mission/test-mission-claim.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { classifyEnvelope } from '../../../kit/fleet-conductor/index.js';
import { runMission } from '../fleet/fleet-relay-mission-yield.js';
import type { SimWorldScenario } from '../types.js';

const SESSION = '019f0000-1111-7222-8333-444455557777', PR = `RESULT: CELL pr=42 head=${'a'.repeat(40)}`;
const GOAL = 'Build the adapter. A person decides whether the old one is deleted.', SLOW = 'RESULT: CELL blocked=dependencies:the scene runs longer than 150 seconds';
interface Turn { args: string[]; prompt: string; work: string }

/** One mission: `body` is what the provider does in each of its turns; it returns the answer. */
async function mission(root: string, agent: MissionAgent, body: (turn: Turn, n: number) => string) {
  const host = join(root, 'host'), work = join(root, 'work'), store = createMissionOutStore(root), turns: Turn[] = [], out = join(root, 'answer.md');
  mkdirSync(join(host, '.codex'), { recursive: true }); mkdirSync(work, { recursive: true }); mkdirSync(join(root, 'seat-state'), { recursive: true });
  writeFileSync(join(host, '.codex', 'auth.json'), JSON.stringify({ tokens: { access_token: 'synthetic' } }));
  for (const args of [['init', '-q', '-b', 'main'], ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base', '--allow-empty']]) {
    assert.equal(spawnSync('git', args, { cwd: work }).status, 0);
  }
  const record = store.create({ agent, prompt: GOAL, cwd: work, outputPath: `${out}.tmp`, targetOutputPath: out });
  const turn = (args: string[], prompt: string) => { const t = { args, prompt, work }; turns.push(t); writeFileSync(record.outputPath, body(t, turns.length)); };
  const ports: LiveCodexHomePorts = { accounts: () => [{ account: 'default', homes: [] }], pace: () => ({}), hasLogin: () => true, home: () => host };
  const fake = ((_command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end(prompt: string) {
      child.stdout.write(`${JSON.stringify({ type: 'thread.started', thread_id: SESSION })}\n`);
      turn(args, prompt);
      setTimeout(() => child.emit('close', 0), 5);
    } } });
    return child;
  }) as unknown as typeof spawn;
  const run = agent === 'codex' ? createProcessAgentRunner(root, fake, { PATH: '/bin', HOME: host }, ports) : async (_r: unknown, prompt: string) => { turn([], prompt); return { code: 0 }; };
  await runMissionOutWorker(root, record.missionId, run, { ...testMissionClaim, progress: () => null });
  return { ...store.read(record.missionId)!, turns };
}
const folderIn = (prompt: string): string => dirname(/the file is (\S+)\)/.exec(prompt)![1]!);

const cases: Record<string, { title: string; run(root: string): Promise<void> }> = {
  'MISSION-BLOCKED-SAME-SESSION': { title: 'Work called a blocker goes back into the same session, and the mission ends on the pull request', async run(root) {
    const m = await mission(root, 'codex', (_t, n) => n === 1 ? SLOW : PR);
    assert.deepEqual([m.status, m.result?.trim(), m.turns.length, m.tried?.length], ['completed', PR, 2, 2], m.error);
    assert.deepEqual(m.turns[1]!.args.slice(-3), ['resume', SESSION, '-']);
    assert.ok(/other-pr/.test(m.turns[1]!.prompt) && !m.turns[1]!.prompt.includes('Build the adapter'));
  } },
  'MISSION-BLOCKED-NO-SESSION': { title: 'A body that keeps no session goes on in the same folder with the goal and its own last words', async run(root) {
    const m = await mission(root, 'agy', (t, n) => { if (n === 1) writeFileSync(join(t.work, 'half.ts'), 'export {};\n'); return n === 1 ? SLOW : PR; });
    assert.deepEqual([m.status, m.result?.trim(), m.turns.length, existsSync(join(root, 'work', 'half.ts'))], ['completed', PR, 2, true], m.error);
    for (const part of ['Build the adapter', SLOW, 'other-pr']) assert.ok(m.turns[1]!.prompt.includes(part), part);
  } },
  'MISSION-BLOCKED-PROVEN': { title: 'A decision the goal leaves to a person and a refused command end the mission at once', async run(root) {
    const decision = await mission(join(root, 'decision'), 'codex', () => 'RESULT: CELL blocked=decision: «A person decides whether the old one is deleted.»');
    assert.deepEqual([decision.status, decision.turns.length], ['completed', 1], decision.error);
    let dir = '';
    const access = await mission(join(root, 'access'), 'codex', (t, n) => {
      if (n === 2) { dir = folderIn(t.prompt); writeFileSync(join(dir, 'blocked.txt'), '$ git push origin HEAD\nremote: Permission to acme/repo denied\n'); }
      return 'RESULT: CELL blocked=access: the push';
    });
    assert.deepEqual([access.status, access.turns.length, existsSync(dir)], ['completed', 2, false], access.error);
    // the word alone, with a sentence the goal does not have, proves nothing
    const invented = await mission(join(root, 'invented'), 'codex', (_t, n) => n === 1 ? 'RESULT: CELL blocked=decision: «A person decides about the spot check.»' : PR);
    assert.deepEqual([invented.result?.trim(), invented.turns.length], [PR, 2], invented.error);
  } },
  'MISSION-BLOCKED-STUBBORN': { title: 'A body that repeats the claim and changes nothing fails as unproven, and the fleet starts the goal again', async run(root) {
    const m = await mission(root, 'codex', () => SLOW), why = `Error: ${m.error}`;
    assert.deepEqual([m.status, m.turns.length, /blocked-unproven after 2 more/.test(m.error ?? '')], ['failed', 3, true], m.error);
    assert.deepEqual(classifyEnvelope(why, loadFleetConductorPolicy()), { cls: 'blocked-unproven', action: 'retry', organ: null });
  } },
  'MISSION-BLOCKED-WORKING': { title: 'A body that works on between its claims is not cut by the count', async run(root) {
    const m = await mission(root, 'codex', (t, n) => { writeFileSync(join(t.work, `part-${n}.ts`), `export const n = ${n};\n`); return n < 6 ? SLOW : PR; });
    assert.deepEqual([m.status, m.result?.trim(), m.turns.length], ['completed', PR, 6], m.error);
  } },
  'MISSION-BLOCKED-RELAY': { title: 'A mission that thinks at HQ gets the same answer inside its session and ships its work', async run(root) {
    const m = await runMission(root, 'claim');
    assert.deepEqual([m.status, m.prompts.length, m.shipments], ['completed', 1, [{ content: 'Hello', exactHead: true }]], m.error);
    assert.match(m.prompts[0]!, /other-pr/);
  } },
  'MISSION-BLOCKED-RELAY-STUBBORN': { title: 'A brain at HQ that only repeats the claim, with no tool run, ends the mission; no other brain starts the count again', async run(root) {
    const m = await runMission(root, 'claim-only');
    assert.deepEqual([m.status, m.seen, m.shipments.length], ['failed', ['first', 'first', 'first'], 0], m.error);
    assert.match(m.error ?? '', /blocked-unproven after 2 more/);
  } },
};

export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(cases).map(([id, c]) => ({ id, title: c.title, async run(ctx) {
  const root = join(ctx.universeRoot, id);
  mkdirSync(root, { recursive: true });
  try { await c.run(root); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the word «blocked» was read as something else', diff: String(error).slice(0, 1500) }; }
} }));
