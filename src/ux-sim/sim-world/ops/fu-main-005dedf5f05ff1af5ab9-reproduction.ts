// C1: run the named test through the fleet mission worker, then harvest its measured answer.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenarioContext } from '../types.js';

const CELL = 'FU-MAIN-005DEDF5F05FF1AF5AB9';
const TEST = 'src/ux-sim/sim-world/ops/fu-recovery-3d28209da3410241b151-867.sim.test.ts';

export async function reproduceCell(ctx: SimWorldScenarioContext) {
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
  const goal = { id: CELL, title: `RECOVERY test failure 701200C055185D650972-1839`, version: '0.4.24', kind: 'main-red', external: true, world: 'ops', priority: 'P0', route: 'goal', why: 'failure-inbox 701200C055185D650972-1839', repairKey: 'sim', status: 'verified', at: at.toISOString(), attempts: 0, triedHosts: [], files: [TEST], done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.', goal: `${CELL} — repair\n\nTask: ${JSON.stringify({ kind: 'test', ref: `${TEST} > lost capsule reaches RUN-DOCTOR` })}\n\n${contractDocumentBlock(simCellContract(CELL))}\n` } as unknown as GoalRow;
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
  const answerPath = join(home, 'answer');
  const answer = existsSync(answerPath) ? readFileSync(answerPath, 'utf8') : undefined;
  const measured = `${TEST} is green on main: nothing to do, no brain was asked.\nCHILD_RESULT ${CELL} pr=none test-green ${sha} 1 pass 0 fail`;
  if (asked !== 0 || reply !== measured || answer !== measured) {
    return simWorldFailure(`C1 expected the named test's measured green evidence in both reply and answer without an agent, observed agent calls=${asked}, reply=${JSON.stringify(reply)}, answer=${JSON.stringify(answer)}`, `expected=${JSON.stringify(measured)}`);
  }
  ended = now.status === 'completed' && reply ? { status: 'done', summary: reply, ...(now.testedGreen ? { testedGreen: true } : {}) } : { status: 'failed', summary: String(now.error) };
  nodeHarvest({ ...d, now: new Date(+at + 600_000) });
  const ledger = readLedger({ dir }), row = ledger.goals[CELL], outcome = Object.values(ledger.batches)[0]?.outcomes?.[0];
  const expected = `test green ${sha} 1 pass 0 fail`;
  if (asked !== 0 || now.testedGreen !== true || row?.status !== 'done' || row.greenReceipt !== expected || row.pr !== undefined || outcome?.class !== 'closed-with-evidence') {
    return simWorldFailure(`C1 expected measured green close without PR, observed status=${row?.status} receipt=${row?.greenReceipt} pr=${row?.pr} brain=${asked} worker=${now.status} outcome=${outcome?.class}`, `reply=${reply ?? 'none'} error=${now.error ?? 'none'}`);
  }
  ctx.recorder.event('c1-reproduced-and-closed', { cell: CELL, test: TEST, sha, receipt: row.greenReceipt });
  return { ok: true as const };
}
