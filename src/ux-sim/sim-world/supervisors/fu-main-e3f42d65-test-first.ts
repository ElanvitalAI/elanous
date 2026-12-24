import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { askFirstLine } from '../../../worker/already-green.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';

const id = 'FU-MAIN-E3F42D6500178E296C97';
const testFile = 'bin/elanous.test.ts';
const source = resolve(import.meta.dir, '../../../..');

// Local Git is the outside server; the worker, test runner, mission store and harvest are real.
export async function testFirst(root: string) {
  const dir = join(root, 'test-first'); mkdirSync(dir, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const head = git(source, 'rev-parse', 'origin/main');
  const bare = join(dir, 'origin.git'), repo = join(dir, 'repo');
  git(source, 'clone', '-q', '--bare', '--shared', source, bare);
  git(dir, 'clone', '-q', '--shared', '--no-checkout', bare, repo);
  symlinkSync(join(source, 'node_modules'), join(repo, 'node_modules'), 'dir');
  const run = async (sha: string, label: string) => {
    git(bare, 'update-ref', 'refs/heads/main', sha);
    const home = join(dir, label); mkdirSync(home, { recursive: true });
    const store = createMissionOutStore(home);
    const mission = store.create({ agent: 'codex', cwd: repo, prompt: askFirstLine(id, testFile), deliverable: 'code', outputPath: join(home, 'internal'), targetOutputPath: join(home, 'answer') });
    let asked = 0;
    await runMissionOutWorker(home, mission.missionId, async () => { asked++; return { code: 1, stderr: 'no brain available', turns: 1 }; }, { bodyOrder: a => [a], seat: async () => null });
    const record = store.read(mission.missionId)!;
    const reply = store.replies(mission.missionId).find(r => r.done)?.text;
    return { record, reply, asked };
  };
  const green = await run(head, 'green');
  assert.equal(green.asked, 0, `C1 green test asked a brain: expected 0, observed ${green.asked}`);
  assert.equal(green.record.testedGreen, true, `C1 green test was not measured: expected true, observed ${green.record.testedGreen}`);
  assert.ok(green.reply, `C1 green test gave no receipt: expected a receipt, observed ${green.reply}`);
  const fleet = join(dir, 'loop-agents/fleet-conductor'); mkdirSync(fleet, { recursive: true });
  const goal = { id, version: '0.4.26', kind: 'implement', world: 'supervisors', priority: 'P0', title: id, done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.', route: 'goal', external: true, why: 'failure-inbox test', status: 'placed', host: 'server', batch: 'b', attempts: 0, at: '2026-12-23T00:00:00.000Z', triedHosts: [] } as GoalRow;
  writeFileSync(ledgerPath({ dir: fleet }), JSON.stringify({ goals: { [id]: goal }, batches: { b: { id: 'b', host: 'server', goals: [id], at: goal.at, state: 'placed', executionPath: 'mission', missionId: missionId(green.record) } }, pregates: {} }));
  const d = { dir: fleet, now: new Date('2026-12-23T00:10:00Z'), policy: loadFleetConductorPolicy(), runId: 'sim', ports: { readMission: () => ({ status: 'done', summary: green.reply!, testedGreen: green.record.testedGreen, id: missionId(green.record) }), hosts: () => ['server'], prView: () => null, boardList: () => [], crossStatus: () => new Map(), mainSubjectsRead: () => [] } } as unknown as ConductorDeps;
  const harvest = nodeHarvest(d), closed = readLedger(d).goals[id];
  assert.equal(closed?.status, 'done', `C1 green test was not closed: expected done, observed ${closed?.status}`);
  assert.match(closed?.greenReceipt ?? '', new RegExp(`^test green ${head} [1-9][0-9]* pass 0 fail$`), `C1 missing test evidence: expected green receipt for ${head}, observed ${closed?.greenReceipt}`);
  assert.equal(closed?.pr, undefined, `C1 green test opened a PR: expected none, observed ${closed?.pr}`);
  assert.deepEqual(harvest.queued, [], `C1 green test queued a PR: expected [], observed ${JSON.stringify(harvest.queued)}`);
  return { head, receipt: closed?.greenReceipt };
}
function missionId(record: { missionId: string }) { return record.missionId; }
