// The mission worker, git, Bun and conductor are real; only the test repository and brain are fixtures.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from '../fleet/cell-contract.js';

const CELL = 'FU-MAIN-624814BF296047E50629';
const AT = Date.parse('2026-12-24T00:00:00Z');

export async function verifyWorker(root: string) {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const origin = join(root, 'origin.git'), repo = join(root, 'repo');
  mkdirSync(origin, { recursive: true });
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(root, 'clone', '-q', origin, repo);
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src/green.test.ts'), "import { test, expect } from 'bun:test';\ntest('case', () => expect(1).toBe(1));\n");
  writeFileSync(join(repo, 'src/red.test.ts'), "import { test, expect } from 'bun:test';\ntest('passing control', () => expect(1).toBe(1));\ntest('case', () => expect(1).toBe(2));\n");
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'fixtures'); git(repo, 'push', '-q', 'origin', 'HEAD:main');
  const sha = git(repo, 'rev-parse', 'HEAD'), policy = loadFleetConductorPolicy();
  const go = async (test: 'green' | 'red', prState?: 'OPEN' | 'CLOSED') => {
    const dir = join(root, prState ?? test, 'loop-agents/fleet-conductor'); mkdirSync(dir, { recursive: true });
    const file = `src/${test}.test.ts`;
    const goal = { id: CELL, title: 'RECOVERY test failure 4D177D77F2870B08226E-238', version: '0.4.25', kind: 'main-red', external: true, world: 'supervisors', priority: 'P0', route: 'goal', why: 'failure-inbox 4D177D77F2870B08226E-238', repairKey: 'sim', status: 'verified', at: new Date(AT).toISOString(), attempts: 0, triedHosts: [], files: [file], done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.', goal: `${CELL} — repair\n\nTask: ${JSON.stringify({ kind: 'test', ref: `${file} > case` })}\n\n${contractDocumentBlock(simCellContract(CELL))}\n` } as unknown as GoalRow;
    writeFileSync(ledgerPath({ dir }), JSON.stringify({ goals: { [CELL]: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission', repair: 'mission', 'main-red': 'mission' }, spot: {} }, limited: {} }));
    let prompt = '', ended: { status: string; summary: string; testedGreen?: true } | null = null;
    const d = { dir, runId: 'sim', now: new Date(AT + 60_000), policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } }, ports: {
      hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, host: '', why: 'sim' }), prView: () => prState ? { state: prState, isDraft: false, head: sha } : null,
      mail: () => true, openRepairs: () => [], missionAvailable: () => ({ door: 'native', why: 'sim' }), cellBodies: () => new Map(), crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [],
      readMission: () => ended ? { ...ended, id: 'm1' } : { status: 'running', id: 'm1' },
      launch: () => { throw new Error('C1 expected mission entry, observed capsule entry'); }, launchMission: (_h: string, _b: string, text: string) => { prompt = text; return { ok: true, id: 'm1' }; },
    } } as unknown as ConductorDeps;
    await nodePlace(d);
    assert.ok(prompt, `C1 expected mission placement for ${file}, observed no mission`);
    if (prState) {
      ended = { status: 'done', summary: `CHILD_RESULT ${CELL} pr=49884 head=${sha}` };
      const harvest = nodeHarvest({ ...d, now: new Date(AT + 600_000) });
      return { harvest, row: readLedger({ dir }).goals[CELL], asked: 0, worker: undefined };
    }
    const home = join(root, test, 'server'); mkdirSync(home, { recursive: true });
    const store = createMissionOutStore(home), mission = store.create({ agent: 'codex', cwd: repo, prompt, deliverable: 'code', outputPath: join(home, 'internal'), targetOutputPath: join(home, 'answer') });
    let asked = 0;
    await runMissionOutWorker(home, mission.missionId, async () => { asked++; return { code: 1, stderr: 'external brain unavailable', turns: 1 }; }, { bodyOrder: a => [a], seat: async () => null });
    const worker = store.read(mission.missionId)!, reply = store.replies(mission.missionId).find(r => r.done)?.text;
    ended = worker.status === 'completed' && reply ? { status: 'done', summary: reply, ...(worker.testedGreen ? { testedGreen: true } : {}) } : { status: 'failed', summary: String(worker.error) };
    nodeHarvest({ ...d, now: new Date(AT + 600_000) });
    return { asked, worker, harvest: undefined, row: readLedger({ dir }).goals[CELL] };
  };
  const green = await go('green');
  assert.equal(green.asked, 0, `C1 expected green test before brain, observed ${green.asked} brain calls`);
  assert.equal(green.worker?.testedGreen, true, `C1 expected worker to run green test, observed testedGreen=${green.worker?.testedGreen}`);
  assert.equal(green.row?.status, 'done', `C1 expected green goal done, observed ${green.row?.status}`);
  assert.equal(green.row?.greenReceipt, `test green ${sha} 1 pass 0 fail`, `C1 expected measured green receipt, observed ${green.row?.greenReceipt}`);
  assert.equal(green.row?.pr, undefined, `C1 expected no PR for green test, observed ${green.row?.pr}`);
  const red = await go('red');
  assert.equal(red.asked, 1, `C1 expected red test to reach the brain, observed ${red.asked} brain calls`);
  assert.notEqual(red.row?.status, 'done', `C1 expected red test to remain open, observed ${red.row?.status}`);
  assert.equal(red.worker?.testedGreen, undefined, `C1 expected no green receipt for red test, observed ${red.worker?.testedGreen}`);
  const open = await go('green', 'OPEN');
  assert.deepEqual(open.harvest?.queued, [49884], `U1 expected open mission PR 49884 queued, observed ${JSON.stringify(open.harvest?.queued)}`);
  const closed = await go('green', 'CLOSED');
  assert.deepEqual(closed.harvest?.queued, [], `U1 expected closed mission PR 49884 not queued, observed ${JSON.stringify(closed.harvest?.queued)}`);
}
