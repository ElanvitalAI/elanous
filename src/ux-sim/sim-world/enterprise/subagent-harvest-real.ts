// The batch envelope comes from the in-process agent/capsule driver, not a handwritten result.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { join } from 'node:path';
import { capsuleScene } from '../fleet/subagent-capsule-path.js';
import { loadHeteroBodyContract } from '../../../kit/hetero-body/contract.js';
import { receiveHandoff } from '../../../worker/child-work-graph.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenarioContext } from '../types.js';

async function childHandoff(root: string) {
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(repo, ['init', '-q', '-b', 'main']); writeFileSync(join(repo, 'shared.txt'), 'base\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  const remote = join(root, 'remote.git'); git(repo, ['init', '-q', '--bare', remote]); git(repo, ['remote', 'add', 'origin', remote]); git(repo, ['push', '-qu', 'origin', 'main']);
  const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'child-proof', repo }), universe: 'sim', stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
  const driver = createChildHarnessFleetDriver({ git, start: () => { throw Error('unexpected child'); }, rssBytes: () => null, openDraftPr: () => 'https://github.com/sim/repo/pull/1', prExists: () => true }, {
    runBody: async body => { writeFileSync(join(body.cwd, 'shared.txt'), 'agent-1\n'); git(body.cwd, ['add', '.']); git(body.cwd, ['commit', '-qm', 'edit']); return { state: 'done', turns: 1, sessionId: null, reason: 'synthetic', reply: 'done' }; },
    rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null,
  });
  const policy = loadWorkerFleetPolicy(); let finish!: () => void; const done = new Promise<void>(resolve => { finish = resolve; });
  const spawned = await driver.spawn({ goal: 'Update shared.txt', owner: 'sim', params: { repo, workdir } }, policy.drivers['child-harness']!, e => { if (e.kind === 'result') finish(); });
  await done;
  const end = driver.end(spawned.ref);
  const ref = driver.handoff(spawned.ref);
  await driver.cleanup!(spawned.ref, policy.drivers['child-harness']!);
  if (end?.state !== 'done' || !end.reason.includes('synthetic') || end.reason.includes(' · handoff ')) return null;
  return ref;
}

export async function realSubagentHarvest(ctx: SimWorldScenarioContext) {
  const child = await childHandoff(join(ctx.universeRoot, 'child'));
  if (!child || receiveHandoff(loadHeteroBodyContract(), child).outcome !== 'ready') return { ok: false as const, diff: 'child handoff missing or not ready' };
  const childManifest = JSON.parse(readFileSync(child.manifestPath, 'utf8'));
  for (const level of ['L2a', 'L2b'] as const) {
  const actual = await capsuleScene(join(ctx.universeRoot, `real-${level}`), false, undefined, level === 'L2a', undefined, 'https://github.com/sim/repo', level);
  const envelope = actual.result.envelopes[0];
  const handoff = actual.handoffs[0];
  if (!handoff || receiveHandoff(loadHeteroBodyContract(), handoff).outcome !== 'ready')
    return { ok: false as const, diff: `${level} helper did not leave a receivable product handoff: ${JSON.stringify(handoff)}` };
  const manifest = JSON.parse(readFileSync(handoff.manifestPath, 'utf8'));
  const shape = (m: typeof manifest) => ({ keys: Object.keys(m).sort(), from: Object.keys(m.from).sort(), fileKeys: [...new Set<string>(m.files.map((f: object) => JSON.stringify(Object.keys(f).sort())))].sort() });
  if (JSON.stringify(shape(manifest)) !== JSON.stringify(shape(childManifest))) return { ok: false as const, diff: `${level} helper/child handoff fields differ: ${JSON.stringify({ helper: shape(manifest), child: shape(childManifest) })}` };
  if (manifest.apiVersion !== 'elanous/handoff@1' || !manifest.files.some((f: { path: string }) => f.path === 'result.patch'))
    return { ok: false as const, diff: `${level} helper handoff did not name its committed patch: ${JSON.stringify(manifest)}` };
  if (actual.childStarts !== 0 || actual.agents.length !== 1 || envelope?.state !== 'done')
    return { ok: false as const, diff: `${level} in-process batch expected one done agent and zero child starts, observed ${JSON.stringify({ childStarts: actual.childStarts, agents: actual.agents, envelope })}.` };
  const id = envelope.id;
  const dir = join(ctx.universeRoot, `real-${level}-conductor`); mkdirSync(dir, { recursive: true });
  const at = '2026-12-21T10:00:00.000Z';
  const g: GoalRow = { id, version: '0.4.24', priority: 'P0', title: 'Synthetic edit', kind: 'implement', world: 'elan-organ', done: 'Open a PR', route: 'goal', why: 'synthetic', at, status: 'placed', batch: 'batch', attempts: 0, triedHosts: [] };
  const ledger: Ledger = { goals: { [id]: g }, pregates: {}, batches: { batch: { id: 'batch', host: 'synthetic-worker', goals: [id], at, state: 'placed', account: null, executionPath: 'subagent', hostClass: 'local', goalKinds: { [id]: 'implement' } } } };
  const ports = { hosts: () => ['synthetic-worker'], prView: (number: number) => actual.requests[number - 1] ? { state: 'OPEN', ...actual.requests[number - 1] } : null, crossStatus: () => new Map(), preemptible: () => false, readBatch: () => JSON.stringify(actual.result) } as unknown as ConductorPorts;
  const d: ConductorDeps = { dir, now: new Date('2026-12-21T10:12:00.000Z'), ports, policy: loadFleetConductorPolicy(), runId: ctx.scenarioId };
  writeFileSync(ledgerPath(d), JSON.stringify(ledger));
  await nodeHarvest(d);
  const result = readLedger(d);
  const row = result.batches.batch?.outcomes?.[0];
  ctx.recorder.event('real-subagent.harvest', { level, row, goal: result.goals[id] });
  if (row?.goal !== id || row.body !== 'subagent')
    return { ok: false as const, diff: `Real ${level} harvest expected subagent outcome for ${id}, observed ${JSON.stringify(row ?? null)}.` };
  const request = actual.requests[0];
  if (actual.requests.length !== 1 || request?.isDraft !== true || !request.head || request.head === actual.originalBase)
    return { ok: false as const, diff: `Real ${level} batch expected one draft for a new commit, observed ${JSON.stringify({ requests: actual.requests, base: actual.originalBase })}.` };
  }
  const empty = await capsuleScene(join(ctx.universeRoot, 'real-L2a-empty'), false, undefined, true, undefined, 'https://github.com/sim/repo', 'L2a', false, undefined, true);
  const emptyRef = empty.handoffs[0];
  if (!emptyRef) return { ok: false as const, diff: 'no-change helper left no handoff' };
  const emptyManifest = JSON.parse(readFileSync(emptyRef.manifestPath, 'utf8'));
  if (emptyManifest.files.some((f: { path: string }) => f.path === 'result.patch') || !empty.result.envelopes[0]?.summary.includes('CAPSULE_NO_CHANGE'))
    return { ok: false as const, diff: `no-change helper invented a result: ${JSON.stringify({ manifest: emptyManifest, envelope: empty.result.envelopes[0] })}` };
  const emptyDir = join(ctx.universeRoot, 'empty-conductor'); mkdirSync(emptyDir, { recursive: true });
  const emptyId = empty.result.envelopes[0]!.id, at = '2026-12-21T10:00:00.000Z';
  const goal: GoalRow = { id: emptyId, version: '0.4.24', priority: 'P0', title: 'Synthetic edit', kind: 'implement', world: 'elan-organ', done: 'Edit', route: 'goal', why: 'synthetic', at, status: 'placed', batch: 'batch', attempts: 0, triedHosts: [] };
  const emptyLedger: Ledger = { goals: { [emptyId]: goal }, pregates: {}, batches: { batch: { id: 'batch', host: 'synthetic-worker', goals: [emptyId], at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: { [emptyId]: 'implement' } } } };
  const emptyDeps: ConductorDeps = { dir: emptyDir, now: new Date('2026-12-21T10:12:00.000Z'), runId: ctx.scenarioId, policy: loadFleetConductorPolicy(), ports: { hosts: () => ['synthetic-worker'], prView: () => null, crossStatus: () => new Map(), preemptible: () => false, readBatch: () => JSON.stringify(empty.result) } as unknown as ConductorPorts };
  writeFileSync(ledgerPath(emptyDeps), JSON.stringify(emptyLedger)); await nodeHarvest(emptyDeps);
  if (readLedger(emptyDeps).batches.batch?.outcomes?.[0]?.class !== 'no-change') return { ok: false as const, diff: 'real no-change helper did not harvest as no-change' };
  const refused = await capsuleScene(join(ctx.universeRoot, 'real-L2a-refused'), false, undefined, true, undefined, 'https://github.com/sim/repo', 'L2a', true);
  const refusedEnv = refused.result.envelopes[0];
  const outcomesPath = join(ctx.universeRoot, 'real-L2a-refused', 'state', 'capsule-workspace-outcomes.jsonl');
  const refusedOutcome = existsSync(outcomesPath)
    ? JSON.parse(readFileSync(outcomesPath, 'utf8').trim().split('\n').at(-1)!) as { outcome?: string; patchBytes?: number }
    : null;
  if (!refused.handoffs[0] || receiveHandoff(loadHeteroBodyContract(), refused.handoffs[0]).outcome !== 'ready')
    return { ok: false as const, diff: `PR refusal lost the helper handoff: ${JSON.stringify(refused.handoffs)}` };
  const keptPatch = join(refused.handoffs[0].artifactsDir, 'result.patch');
  if (!existsSync(keptPatch) || !readFileSync(keptPatch, 'utf8').includes('+agent-1'))
    return { ok: false as const, diff: 'PR refusal lost the committed salvage patch' };
  if (refusedEnv?.state !== 'failed' || !refusedEnv.summary.includes('draft PR failed: Synthetic PR door refusal')
    || refusedOutcome?.outcome !== 'committed' || !(refusedOutcome?.patchBytes && refusedOutcome.patchBytes > 0)) {
    return { ok: false as const, diff: `Real L2a PR refusal expected committed outcome and preserved patch, observed ${JSON.stringify({ refusedEnv, refusedOutcome })}.` };
  }
  return { ok: true as const };
}
