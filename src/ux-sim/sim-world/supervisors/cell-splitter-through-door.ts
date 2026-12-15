// CELL-SPLITTER-THROUGH-DOOR — split children go through the cell door.
//   C1 (r1 must 1): the REAL split entry runs — register → runSubCell → `eln fleet batch` (its goals-file reader) → runFleetBatch → the
//      child-harness driver. Faked boundaries only: the ledger CLI · the `eln fleet batch` process (run in-process here) · the host
//      slot ledger · the child process (it looks at its checkout, commits, «opens» a PR) · the PR read. The three proof shards are
//      observed in the child's checkout when it starts.
//   C2 (r1 must 2): a child whose PR head drops the shards is not done — the driver reads the PR head's tree and names what is missing.
//   C3 (r2): with no PR read, a child that SAYS a sha (one that carries the shards) other than its PR ref's head is refused — the reply
//      sha counts only when refs/pull/<n>/head names the same commit.
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import { contractFromGoal } from '../../../kit/goal-contract/index.js';
import { liveFleetDecomposePorts } from '../../../worker/fleet-decompose-live.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { runFleetBatch, type BatchGoal, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { resolveCurrentElanWorkdir } from '../../../worker/workdir-contract.js';
import { loadCellDoorPolicy, splitProofRefusal } from '../../../kit/cell-door/index.js';
import { writeSimKitScene } from '../../simkit/scaffold.js';
import { simCli } from '../../in-process-cli.js';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import { loadFleetDecomposePolicy, subcellContractFor, type SubCell } from '../../../worker/fleet-decompose.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const shardsOf = (id: string): string[] => {
  const slug = id.toLowerCase();
  return [`src/ux-sim/sim-world/supervisors/${slug}.ts`, `src/ux-sim/worlds/packs/supervisors/${slug}.yaml`, `src/ux-sim/worlds/expect/supervisors/${slug}.json`];
};

/** C1 · C2: register → runSubCell → fleet batch → child driver, with only the process / ledger boundaries replaced. */
async function throughTheDoor(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const git = (cwd: string, args: readonly string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commitIn = (cwd: string, message: string): string => {
    git(cwd, ['add', '-A']);
    git(cwd, ['-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', message]);
    return git(cwd, ['rev-parse', 'HEAD']).trim();
  };
  const repo = mkdtempSync(join(ctx.universeRoot, 'split-repo-'));
  git(repo, ['init', '-q']);
  writeFileSync(join(repo, 'README.md'), 'split fixture\n');
  commitIn(repo, 'base');
  git(repo, ['remote', 'add', 'origin', repo]); // the PR refs (refs/pull/<n>/head) live in this repo
  const board = mkdtempSync(join(ctx.universeRoot, 'split-chain-board-'));
  const DROP = 'SPLIT-SIM-3';
  const LIAR = 'SPLIT-SIM-4';
  const children = ['SPLIT-SIM-1', 'SPLIT-SIM-2', DROP, LIAR];
  const noPrRead = new Set<number>();
  // the child process: which split cell it is (its scaffolded scene shard) · what its checkout held at start · its PR head
  const prHeads = new Map<number, string>();
  const atStart = new Map<string, string[]>();
  let nextPr = 4100 + ctx.seed * 10;
  const host: ChildHarnessHost = {
    git: (cwd, args) => git(cwd, args),
    rssBytes: () => null,
    prExists: (ref) => prHeads.has(Number(ref)),
    prHead: (pr) => { const head = noPrRead.has(pr) ? undefined : prHeads.get(pr); return head ? { branch: `fleet/split-${pr}`, head, state: 'OPEN', crossRepository: false } : null; },
    start(_argv, cwd) {
      const id = children.find(c => existsSync(join(cwd, shardsOf(c)[0]!))) ?? 'none';
      atStart.set(id, shardsOf(id).filter(f => existsSync(join(cwd, f))));
      const pr = nextPr++;
      // the liar commits the shards, then removes them in its PR head, and names the first commit as its «pushed sha»
      const claimed = id === LIAR ? commitIn(cwd, `${id} shards`) : null;
      if (id === DROP || id === LIAR) for (const f of shardsOf(id)) rmSync(join(cwd, f), { force: true });
      mkdirSync(join(cwd, 'src'), { recursive: true });
      writeFileSync(join(cwd, 'src', `${id.toLowerCase()}.ts`), `export const behavior = ${JSON.stringify(id)};\n`);
      prHeads.set(pr, commitIn(cwd, `${id} child`));
      git(repo, ['update-ref', `refs/pull/${pr}/head`, prHeads.get(pr)!]);
      if (id === LIAR) noPrRead.add(pr);
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
      setTimeout(() => {
        child.stdout.emit('data', Buffer.from(`${JSON.stringify({ stage: 'pr-opened', ok: true, runId: `r-${id}`, engine: 'graph', prNumber: pr, prUrl: `https://example.invalid/o/r/pull/${pr}`,
          ...(claimed ? { detail: `pushed sha ${claimed}` } : {}) })}\n`));
        child.emit('close', 0);
      }, 1);
      return child as unknown as ChildProcess;
    },
  };
  const driver = createChildHarnessFleetDriver(host, { afterDone: null, salvagePushPolicy: null, rulesGatePolicy: null, shipToHqPolicy: null });
  const chPolicy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const workdir = resolveCurrentElanWorkdir({ run: `sim-split-${process.pid}-${ctx.seed}-${Date.now()}`, repo });
  const fleet: RunFleetBatchInput['fleet'] = {
    async spawn(req) {
      try {
        const { ref } = await driver.spawn({ goal: req.goal!, owner: 'sim', params: { ...(req.params ?? {}), workdir } }, chPolicy, () => {});
        return { ok: true, workerId: ref, driver: 'child-harness', selection: null };
      } catch (e) { return { ok: false, refused: e instanceof Error ? e.message : String(e), selection: null }; }
    },
    async collect(id) {
      for (let i = 0; i < 400 && !driver.end(id); i += 1) await new Promise(r => setTimeout(r, 5));
      const c = await driver.collect(id, chPolicy, driver.end(id)?.state === 'done' ? 'done' : 'failed');
      const cleanup = await driver.cleanup!(id, chPolicy);
      return { workerId: id, state: c.result?.ok ? 'done' as const : 'failed' as const, final: true, result: c.result ?? { ok: false, summary: 'no end' }, tail: c.tail ?? null, cleanup };
    },
    async stop() { return { ok: true, detail: 'stopped' }; },
  };
  // the `eln fleet batch --goals-file` process, in-process: its own goals reader → contracts → runFleetBatch (cell door = always granted)
  const batch = async (args: readonly string[]): Promise<{ ok: boolean; out: string }> => {
    const goals: BatchGoal[] = parseGoalsText(readFileSync(args[args.indexOf('--goals-file') + 1]!, 'utf8')).map((g, i) => {
      const contract = contractFromGoal(g);
      if ('error' in contract) throw new Error(contract.error);
      return { ...g, id: g.id ?? `g${i + 1}`, contract: contract.value } as BatchGoal;
    });
    const out = await runFleetBatch({ goals, kind: 'child-harness', fleet, params: { repo }, owner: 'sim',
      cellDoor: { claim: () => ({ ok: true }), bind: () => {}, release: () => {} },
      host: { hostname: 'sim', totalRamMb: 32768, freeRamMb: 32768, cpus: 1, load1: 0 },
      policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true } });
    return { ok: true, out: JSON.stringify({ envelopes: out.envelopes }) };
  };
  const ports = await liveFleetDecomposePorts({ repo, policy: loadFleetDecomposePolicy(), eln: [], batch,
    hostClaim: () => ({ granted: true, why: 'sim slot', release: () => {} }),
    ledger: async (args, contract) => {
      const id = args[3];
      if (!id || !contract) return { ok: false, out: 'missing contract' };
      writeFileSync(join(board, `${id}.json`), contract);
      return { ok: true, out: 'registered' };
    } });
  const parent = { id: 'SPLIT-SIM', goal: 'legacy parent' };
  const subs: SubCell[] = children.map(id => ({ id, title: id, files: [`src/${id.toLowerCase()}.test.ts`], doneWhen: 'child behavior', dependsOn: [], sim: `eln sim new supervisors/${id}` }));
  const plan = { subcells: subs };
  const observed: Record<string, unknown> = {};
  for (const sub of subs) {
    const registered = await ports.register(sub, parent, plan);
    if (!registered.ok) return { ok: false, reason: 'register-refused', diff: registered.detail };
    const r = await ports.runSubCell(sub, 1, parent, plan as never);
    const head = r.pr ? prHeads.get(r.pr) : undefined;
    const inHead = head ? git(repo, ['ls-tree', '-r', '--name-only', head]).split('\n').filter(f => shardsOf(sub.id).includes(f)) : [];
    observed[sub.id] = { ok: r.ok, pr: r.pr, atStart: atStart.get(sub.id), inHead, summary: r.summary.slice(0, 300) };
  }
  ctx.recorder.event('sup:split-through-door', observed);
  for (const id of children) {
    const o = observed[id] as { ok: boolean; pr: number | null; atStart?: string[]; inHead: string[]; summary: string };
    if (JSON.stringify(o.atStart) !== JSON.stringify(shardsOf(id))) return { ok: false, reason: 'shards-not-in-child-checkout', diff: JSON.stringify(observed) };
    if (id === DROP) {
      if (o.ok || !o.summary.includes('missing its proof shards')) return { ok: false, reason: 'dropped-shards-accepted', diff: JSON.stringify(observed) };
    } else if (id === LIAR) {
      if (o.ok || !o.summary.includes('is not the PR')) return { ok: false, reason: 'claimed-sha-trusted', diff: JSON.stringify(observed) };
    } else if (!o.ok || o.pr === null || JSON.stringify([...o.inHead].sort()) !== JSON.stringify([...shardsOf(id)].sort())) {
      return { ok: false, reason: 'child-pr-without-proof', diff: JSON.stringify(observed) };
    }
  }
  rmSync(workdir.runDir, { recursive: true, force: true });
  return null;
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadCellDoorPolicy();
  const chain = await throughTheDoor(ctx);
  if (chain) return chain;
  const board = mkdtempSync(join(ctx.universeRoot, 'split-board-'));
  const ports = await liveFleetDecomposePorts({ repo: board, policy: loadFleetDecomposePolicy(), eln: [], ledger: async (args, contract) => {
    const id = args[3];
    if (!id || !contract || args[args.indexOf('--contract') + 1] !== '-') return { ok: false, out: 'missing contract' };
    writeFileSync(join(board, `${id}.json`), contract);
    writeFileSync(join(board, `${id}.body`), args[args.indexOf('--body') + 1] ?? '');
    return { ok: true, out: 'registered' };
  } });
  const sub: SubCell = { id: 'SPLIT-EXISTING-1', title: 'existing proof', files: [], doneWhen: 'child behavior', dependsOn: [], sim: 'eln sim new supervisors/EXISTING', coreId: 'C1', edgeIds: ['E1'] };
  const source = subcellContractFor({ goal: 'legacy parent' }, sub);
  if (!source) return { ok: false, reason: 'missing-contract', diff: sub.id };
  for (const row of [...source.core, ...source.edges, ...(source.universe ?? [])]) row.proof = { kind: 'sim', ref: 'supervisors/EXISTING', status: 'exists' };
  const parent = { id: 'SPLIT-EXISTING', goal: 'parent', contract: source };
  const refused = await ports.register(sub, parent, { subcells: [sub] });
  if (refused.ok || !refused.detail.includes('scene proof not registered') || existsSync(join(board, `${sub.id}.json`))) return { ok: false, reason: 'bare-scene-accepted', diff: refused.detail };
  writeSimKitScene('supervisors/EXISTING', { repoRoot: board, packRoot: join(board, policy.sceneRegistry) });
  const accepted = await ports.register(sub, parent, { subcells: [sub] });
  if (!accepted.ok || !existsSync(join(board, `${sub.id}.json`))) return { ok: false, reason: 'existing-scene-refused', diff: accepted.detail };
  const ordinary = mkdtempSync(join(ctx.universeRoot, 'ordinary-cell-'));
  const out = join(ordinary, 'normal.yaml');
  const cli = await simCli(['work', 'cell', 'new', 'NORMAL', '--claim', 'ordinary', '--edge', 'boundary', '--proof', 'test:proof.test.ts', '--repo', ordinary, '--out', out, '--no-scaffold', '--json'], {
    mode: 'spawn', allowPaths: [['work', 'cell', 'new']], stateRoot: ordinary, configRoot: join(ordinary, 'config'), env: { HOME: ordinary }, timeoutMs: loadSimKitPolicy().run.wallBudgetMs,
  });
  if (cli.exitCode !== 0) return { ok: false, reason: 'ordinary-cell-refused', diff: cli.stderr };
  const output = JSON.parse(cli.stdout);
  if (output.id !== 'NORMAL' || output.contract !== out || JSON.stringify(output.newScenes) !== '["supervisors/NORMAL"]' || JSON.stringify(output.prMustInclude) !== '["proof.test.ts"]' || !existsSync(out) || existsSync(join(ordinary, 'src/ux-sim/worlds/packs/supervisors/normal.yaml'))) return { ok: false, reason: 'ordinary-cell-changed', diff: cli.stdout };
  const isolated = mkdtempSync(join(ctx.universeRoot, 'split-tree-cli-'));
  const childOut = join(isolated, 'child.yaml');
  const childCli = await simCli(['work', 'cell', 'new', 'SPLIT-1', '--claim', 'child behavior', '--edge', 'boundary', '--repo', isolated, '--out', childOut, '--json'], {
    mode: 'spawn', allowPaths: [['work', 'cell', 'new']], stateRoot: isolated, configRoot: join(isolated, 'config'), env: { HOME: isolated }, timeoutMs: loadSimKitPolicy().run.wallBudgetMs,
  });
  if (childCli.exitCode !== 0) return { ok: false, reason: 'split-cell-cli-refused', diff: childCli.stderr };
  const childOutput = JSON.parse(childCli.stdout);
  const childContract = parse(readFileSync(childOut, 'utf8'));
  const childFiles = ['src/ux-sim/sim-world/supervisors/split-1.ts', 'src/ux-sim/worlds/expect/supervisors/split-1.json', 'src/ux-sim/worlds/packs/supervisors/split-1.yaml'];
  if (childContract.core[0]?.proof.ref !== 'supervisors/SPLIT-1' || !childFiles.every(file => childOutput.prMustInclude.includes(file) && existsSync(join(isolated, file))) || splitProofRefusal(childContract, isolated, childOutput.prMustInclude, policy)) {
    return { ok: false, reason: 'split-cell-cli-proof', diff: childCli.stdout };
  }
  ctx.recorder.event('sup:cell-splitter-through-door', { seed: ctx.seed, children: ['SPLIT-SIM-1', 'SPLIT-SIM-2', 'SPLIT-SIM-3'] });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'CELL-SPLITTER-THROUGH-DOOR', title: 'split child contracts and their proof scaffolds', run }];
