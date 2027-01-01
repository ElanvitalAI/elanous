// 12-31: a step of a cell carries its parent and its contract, but no list of files. The server took it for a piece of the splitter, looked for the files
// of its new scene in that list and refused: «split proof scaffold is absent from the implementing PR file list», on every server, called the fault of the
// server and placed again. Real: the conductor's row, the reader of the goals file, the batch, the driver, git. Synthetic: the body, its pull request.
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import { loadCellDoorPolicy, planSplitProofs } from '../../../kit/cell-door/index.js';
import { batchGoalFromRow, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractFromGoal, type GoalContract } from '../../../kit/goal-contract/index.js';
import { runFleetBatch, type BatchGoal, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { resolveCurrentElanWorkdir } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

/** The contract of a goal whose scene nobody has written yet. */
const contractOf = (id: string): GoalContract => {
  const c = simCellContract(id), proof = { kind: 'sim' as const, ref: `supervisors/${id}`, status: 'new' as const };
  return { ...c, sim: { device: 'supervisors', status: 'exists' }, core: c.core.map(r => ({ ...r, proof })), edges: c.edges.map(r => ({ ...r, proof })), universe: (c.universe ?? []).map(r => ({ ...r, proof })) } as GoalContract;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-STEP-OF-A-CELL-STARTS', title: 'A step of a cell starts on its server and writes its own scene; a piece of the splitter still needs its file list',
  async run(ctx) {
    const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const commit = (cwd: string, message: string): string => { git(cwd, 'add', '-A'); git(cwd, '-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', message); return git(cwd, 'rev-parse', 'HEAD').trim(); };
    const repo = join(ctx.universeRoot, 'step-repo'); mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q'); writeFileSync(join(repo, 'README.md'), 'a repository\n'); const base = commit(repo, 'base'); git(repo, 'remote', 'add', 'origin', repo);
    const heads = new Map<number, string>(), started: string[] = []; let pr = 9000;
    const host: ChildHarnessHost = {
      git: (cwd, args) => git(cwd, ...args), rssBytes: () => null, prExists: ref => heads.has(Number(ref)),
      prHead: n => { const head = heads.get(n); return head ? { branch: `fleet/step-${n}`, head, state: 'OPEN', crossRepository: false } : null; },
      start(_argv, cwd) {
        const n = ++pr; started.push(git(cwd, 'status', '--porcelain').trim());
        writeFileSync(join(cwd, `work-${n}.ts`), 'export const done = true;\n'); heads.set(n, commit(cwd, 'the step')); git(repo, 'update-ref', `refs/pull/${n}/head`, heads.get(n)!);
        const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
        setTimeout(() => { child.stdout.emit('data', Buffer.from(`${JSON.stringify({ stage: 'pr-opened', ok: true, runId: `r-${n}`, engine: 'graph', prNumber: n, prUrl: `https://github.com/simkit/fixture/pull/${n}` })}\n`)); child.emit('close', 0); }, 1);
        return child as unknown as ChildProcess;
      },
    };
    const driver = createChildHarnessFleetDriver(host, { afterDone: null, salvagePushPolicy: null, rulesGatePolicy: null, shipToHqPolicy: null }), policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const workdir = resolveCurrentElanWorkdir({ run: `sim-step-${process.pid}-${ctx.seed}-${Date.now()}`, repo });
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn(req) {
        try { const { ref } = await driver.spawn({ goal: req.goal!, owner: 'sim', params: { ...(req.params ?? {}), base, workdir } }, policy, () => {}); return { ok: true, workerId: ref, driver: 'child-harness', selection: null }; }
        catch (e) { return { ok: false, refused: e instanceof Error ? e.message : String(e), selection: null }; }
      },
      async collect(id) {
        for (let i = 0; i < 400 && !driver.end(id); i++) await new Promise(r => setTimeout(r, 5));
        const c = await driver.collect(id, policy, driver.end(id)?.state === 'done' ? 'done' : 'failed'), cleanup = await driver.cleanup!(id, policy);
        return { workerId: id, state: c.result?.ok ? 'done' as const : 'failed' as const, final: true, result: c.result ?? { ok: false, summary: 'no end' }, tail: c.tail ?? null, cleanup };
      },
      async stop() { return { ok: true, detail: 'stopped' }; },
    };
    /** From the row of the conductor to the end of the body, over the file that goes to the server. */
    const go = async (id: string, more: Partial<GoalRow>): Promise<{ state: string; summary: string; ran: number }> => {
      const contract = contractOf(id), text = `${id}: do this step.\n\n## CONTRACT\n\`\`\`yaml\n${JSON.stringify(contract)}\n\`\`\`\n`, before = started.length;
      const row = batchGoalFromRow({ id, contract, goal: text, ...more } as unknown as GoalRow, text, null);
      const goals = parseGoalsText(JSON.stringify([row])).map(g => { const c = contractFromGoal(g); if ('error' in c) throw new Error(c.error); return { ...g, id, contract: c.value } as BatchGoal; });
      const out = await runFleetBatch({ goals, kind: 'child-harness', fleet, params: { repo }, owner: 'sim', cellDoor: { claim: () => ({ ok: true }), bind: () => {}, release: () => {} },
        host: { hostname: 'sim', totalRamMb: 32768, freeRamMb: 32768, cpus: 1, load1: 0 },
        policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true } });
      return { state: String(out.envelopes[0]?.state), summary: String(out.envelopes[0]?.summary).slice(0, 300), ran: started.length - before };
    };
    const listed = planSplitProofs(contractOf('A-LISTED-PIECE'), repo, loadCellDoorPolicy()).files;
    const step = await go('A-CELL-STEP-1', { step: { of: 'A-CELL', says: 'one step', cell: true } as unknown as GoalRow['step'] });
    const unlisted = await go('AN-UNLISTED-PIECE', { split: { parent: 'A-CELL', files: [], text: 'a piece' } });
    const piece = await go('A-LISTED-PIECE', { split: { parent: 'A-CELL', files: listed, text: 'a piece' }, files: listed } as Partial<GoalRow>);
    ctx.recorder.event('step.starts', { step, unlisted, piece, started });
    const fail = (reason: string, seen: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(seen) });
    if (step.ran !== 1 || step.state !== 'done') return fail('the step does not start on its server', step);
    if (unlisted.ran !== 0 || !unlisted.summary.includes('split proof scaffold is absent')) return fail('a piece of the splitter without its files is no longer refused', unlisted);
    if (piece.ran !== 1 || !started.at(-1)?.includes('??') && listed.length === 0) return fail('a piece with its files does not start', piece);
    return { ok: true };
  },
}];
