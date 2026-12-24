// C1: run the named test through the fleet mission worker, then harvest its measured answer.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenarioContext } from '../types.js';

const CELL = 'FU-MAIN-85681F982E95BE815667';
const TEST = 'src/ux-sim/sim-world/contract-proof-owner.test.ts';

export async function reproduceRecovery(ctx: SimWorldScenarioContext) {
  const root = join(ctx.universeRoot, 'c1-reproduction');
  mkdirSync(root, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const source = git('rev-parse', '--show-toplevel');
  const sha = git('-C', source, 'rev-parse', 'origin/main');
  const origin = join(root, 'origin.git'), repo = join(root, 'repo');
  git('clone', '-q', '--bare', '--shared', source, origin);
  git('-C', origin, 'update-ref', 'refs/heads/main', sha);
  git('clone', '-q', '--shared', '--no-checkout', origin, repo);
  symlinkSync(join(source, 'node_modules'), join(repo, 'node_modules'), 'dir');
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const at = new Date('2026-12-24T00:00:00Z');
  const goal = { id: CELL, title: `RECOVERY test failure 6AF84A782EBFC6FE7FAC-2118`, version: '0.4.25', kind: 'main-red', external: true, world: 'supervisors', priority: 'P0', route: 'goal', why: 'failure-inbox 6AF84A782EBFC6FE7FAC-2118', repairKey: 'sim', status: 'verified', at: at.toISOString(), attempts: 0, triedHosts: [], files: [TEST], done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.', goal: `${CELL} — repair\n\nTask: ${JSON.stringify({ kind: 'test', ref: `${TEST} > goal contract sim proofs have one pack` })}\n\n${contractDocumentBlock(simCellContract(CELL))}\n` } as unknown as GoalRow;
  writeFileSync(ledgerPath({ dir }), JSON.stringify({ goals: { [CELL]: goal }, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission', repair: 'mission', 'main-red': 'mission' }, spot: {} }, limited: {} }));
  let prompt = '', ended: { status: string; summary: string; testedGreen?: true } | null = null;
  const policy = loadFleetConductorPolicy();
  const d = { dir, runId: 'sim', now: new Date(+at + 60_000), policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } }, ports: {
    hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, host: '', why: 'sim' }), prView: () => null,
    mail: () => true, openRepairs: () => [], missionAvailable: () => ({ door: 'native', why: 'sim' }), cellBodies: () => new Map(), crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [],
    readMission: () => ended ? { ...ended, id: 'm1' } : { status: 'running', id: 'm1' },
    launch: () => { throw new Error('Expected mission entry, observed capsule entry'); }, launchMission: (_h: string, _b: string, text: string) => { prompt = text; return { ok: true, id: 'm1' }; },
  } } as unknown as ConductorDeps;
  await nodePlace(d);
  if (!prompt) return simWorldFailure('C1 expected a placed mission, observed no mission', `cell=${CELL}`);
  const home = join(root, 'server'); mkdirSync(home, { recursive: true });
  const store = createMissionOutStore(home), m = store.create({ agent: 'codex', cwd: repo, prompt, deliverable: 'code', outputPath: join(home, 'internal'), targetOutputPath: join(home, 'answer') });
  let asked = 0;
  await runMissionOutWorker(home, m.missionId, async () => { asked++; return { code: 1, stderr: 'no external brain', turns: 1 }; }, { bodyOrder: a => [a], seat: async () => null });
  const now = store.read(m.missionId)!, reply = store.replies(m.missionId).find(r => r.done)?.text;
  ended = now.status === 'completed' && reply ? { status: 'done', summary: reply, ...(now.testedGreen ? { testedGreen: true } : {}) } : { status: 'failed', summary: String(now.error) };
  nodeHarvest({ ...d, now: new Date(+at + 600_000) });
  const ledger = readLedger({ dir }), row = ledger.goals[CELL], outcome = Object.values(ledger.batches)[0]?.outcomes?.[0];
  const receipt = row?.greenReceipt ?? '';
  const expected = new RegExp(`^test green ${sha} [1-9][0-9]* pass 0 fail$`);
  if (asked !== 0 || now.testedGreen !== true || row?.status !== 'done' || !expected.test(receipt) || row.pr !== undefined || outcome?.class !== 'closed-with-evidence') {
    return simWorldFailure(`C1 expected measured green close without PR, observed status=${row?.status} receipt=${row?.greenReceipt} pr=${row?.pr} brain=${asked} worker=${now.status} outcome=${outcome?.class}`, `reply=${reply ?? 'none'} error=${now.error ?? 'none'}`);
  }
  ctx.recorder.event('c1-reproduced-and-closed', { cell: CELL, test: TEST, sha, receipt: row.greenReceipt });

  // A real red test on the isolated remote main, not a mocked greenAlready result.
  // The external agent is unavailable: measure the handoff, not a fabricated repair.
  git('-C', repo, 'checkout', '-q', '--detach', sha);
  const redTest = 'scene-red-reproduction.test.ts';
  writeFileSync(join(repo, redTest), "import { test } from 'bun:test';\ntest('red reproduction', () => { throw new Error('red fixture'); });\n");
  git('-C', repo, 'add', redTest);
  git('-C', repo, '-c', 'user.name=Scene', '-c', 'user.email=scene@example.invalid', 'commit', '-qm', 'add failing reproduction');
  const redSha = git('-C', repo, 'rev-parse', 'HEAD');
  git('-C', origin, 'fetch', '-q', repo, 'HEAD:refs/heads/main');
  const red = spawnSync('bun', ['test', redTest], { cwd: repo, encoding: 'utf8', timeout: 60_000 });
  if (red.status !== 1 || !/1 fail/u.test(red.stderr + red.stdout)) {
    return simWorldFailure(`C1 expected one failing reproduction test, observed exit=${red.status} output=${(red.stderr + red.stdout).slice(-500)}`, 'red fixture did not reproduce');
  }
  for (const alternative of ['repair the failing test', 'justify deleting an obsolete test']) {
    const redHome = join(root, alternative.startsWith('repair') ? 'repair' : 'obsolete');
    mkdirSync(redHome, { recursive: true });
    const redStore = createMissionOutStore(redHome);
    const redPrompt = `${prompt.replaceAll(TEST, redTest)}\nIf appropriate, ${alternative}.`;
    const mission = redStore.create({ agent: 'codex', cwd: repo, prompt: redPrompt, deliverable: 'code', outputPath: join(redHome, 'internal'), targetOutputPath: join(redHome, 'answer') });
    let calls = 0;
    await runMissionOutWorker(redHome, mission.missionId, async () => {
      calls++;
      return { code: 1, stderr: 'external agent unavailable', turns: 1 };
    }, { bodyOrder: a => [a], seat: async () => null });
    const result = redStore.read(mission.missionId)!;
    if (calls !== 1 || result.testedGreen === true || result.status !== 'failed') {
      return simWorldFailure(`C1 expected red ${alternative} handed to one body and failed without green receipt, observed calls=${calls} worker=${result.status} testedGreen=${result.testedGreen}`, `error=${result.error ?? 'none'}`);
    }
    ctx.recorder.event('c1-red-body-handoff', { alternative, test: redTest, sha: redSha, calls });
  }
  return { ok: true as const };
}
