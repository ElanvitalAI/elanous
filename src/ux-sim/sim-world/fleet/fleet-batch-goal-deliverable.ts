// SIM-WORLD fleet · FLEET-BATCH-GOAL-DELIVERABLE — `eln fleet batch` goals name what they deliver and the capsule grows that body.
//   L1 FLEET-BATCH-GOAL-DELIVERABLE: a batch goal {deliverable: document} runs through runFleetBatch → the REAL child-harness driver
//      → the work-graph runtime (`eln graph run graphs/work/…yaml`) in a plain folder → done with its envelope · git never called.
//      A goal naming only {completion: research-report} grows the same plain body on graphs/work/research-report.yaml.
//   L2 edges: a goal naming no kind stays a code body (the driver asks git for its checkout · no deliverable param) · an unknown
//      completion is a `refused` envelope and never spawns.
// Faked boundaries only: the graph-run process (a stand-in that writes the body's files and prints the run state) · git (throws).
// The batch, its kind resolution (live policies), the driver, the fleet policy and the work-graph pick are real.
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { loadBatchBodyKinds, runFleetBatch, type BatchGoal, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { resolveCurrentElanWorkdir } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';

interface Seen { goal: string; params: Record<string, unknown>; argv: string[]; gitCalls: number; spawnError: string | null }

export async function batchGoalDeliverable(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-batch-deliverable-'));
  const plain = join(dir, 'plain'); mkdirSync(plain);
  const seen: Seen[] = [];
  let current: Seen | null = null;
  const host: ChildHarnessHost = {
    git() { if (current) current.gitCalls += 1; throw new Error('no git here (plain folder)'); },
    start(a, _cwd, env) {
      current!.argv = [...a];
      const out = env.ELANOUS_ELAN_ARTIFACTS!;
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'report.brief.md'), '# Brief\n');
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean; pid?: number };
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.kill = () => { setTimeout(() => child.emit('close', null), 1); return true; };
      setTimeout(() => {
        writeFileSync(join(out, 'report.brief.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'report.brief', kind: 'doc', title: 'brief',
          path: 'report.brief.md', producedBy: { elan: 'sim', template: 'sim', role: 'writer' }, version: 1, facts: { headline_value: 1 } }));
        child.stdout.emit('data', Buffer.from(`${JSON.stringify({ runId: 'r-sim', status: 'done', path: ['make-doc', 'verify', 'done'] })}\n`));
        child.emit('close', 0);
      }, 2);
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
  };
  const driver = createChildHarnessFleetDriver(host, { afterDone: null });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const workdir = resolveCurrentElanWorkdir({ run: `sim-batch-deliverable-${process.pid}-${Date.now()}`, repo: plain });
  const fleet: RunFleetBatchInput['fleet'] = {
    async spawn(req) {
      current = { goal: req.goal!, params: { ...(req.params ?? {}) }, argv: [], gitCalls: 0, spawnError: null };
      seen.push(current);
      try {
        const { ref } = await driver.spawn({ goal: req.goal!, owner: 'sim', params: { ...(req.params ?? {}), workdir } }, policy, () => {});
        return { ok: true, workerId: ref, driver: 'child-harness', selection: null };
      } catch (e) { current.spawnError = e instanceof Error ? e.message : String(e); return { ok: false, refused: current.spawnError, selection: null }; }
    },
    async collect(id) {
      for (let i = 0; i < 200 && !driver.end(id); i += 1) await new Promise((r) => setTimeout(r, 5));
      await driver.cleanup!(id, policy);
      const end = driver.end(id);
      return { workerId: id, state: end?.state === 'done' ? 'done' as const : 'failed' as const, final: true, result: { ok: end?.state === 'done', summary: `${end?.state} · ${end?.reason ?? ''}` }, tail: null,
        cleanup: { salvaged: [], removed: [], left: [] } };
    },
    async stop() { return { ok: true, detail: 'stopped' }; },
  };
  const goals: BatchGoal[] = [
    { id: 'doc', goal: 'Write a one-page brief', deliverable: 'document' },
    { id: 'report', goal: 'Write a research report', completion: 'research-report' },
    { id: 'code', goal: 'Fix the parser' },
    { id: 'poem', goal: 'Write a poem', completion: 'poem' },
  ];
  try {
    const out = await runFleetBatch({ goals, kind: 'child-harness', fleet, params: { repo: plain }, bodyKinds: await loadBatchBodyKinds(),
      host: { hostname: 'sim', totalRamMb: 32768, freeRamMb: 32768, cpus: 1, load1: 0 },
      policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, maxParallel: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true } });
    const by = (g: string) => seen.find((s) => s.goal === g);
    const env = Object.fromEntries(out.envelopes.map((e) => [e.id, { state: e.state, summary: e.summary.slice(0, 200) }]));
    const graphOf = (s: Seen | undefined) => s?.argv[s.argv.indexOf('run') + 1] ?? '';
    const doc = by('Write a one-page brief'); const report = by('Write a research report'); const code = by('Fix the parser');
    const observed = { env, doc: { params: doc?.params.deliverable, graph: graphOf(doc), git: doc?.gitCalls }, report: { params: [report?.params.deliverable, report?.params.completion], graph: graphOf(report), git: report?.gitCalls },
      code: { deliverable: code?.params.deliverable ?? null, git: code?.gitCalls, spawnError: code?.spawnError?.slice(0, 120) ?? null }, poemSpawned: Boolean(by('Write a poem')) };
    if (env.doc?.state !== 'done' || !graphOf(doc).includes('graphs/work/') || doc?.gitCalls) return { ok: false, reason: 'the document goal did not run the work-graph body in a plain folder', observed };
    if (env.report?.state !== 'done' || !graphOf(report).endsWith('graphs/work/research-report.yaml') || report?.params.completion !== 'research-report') return { ok: false, reason: 'a completion-only goal did not walk its own work graph', observed };
    if (!code || code.params.deliverable !== undefined || code.gitCalls < 1) return { ok: false, reason: 'a goal naming no kind is not the code body any more', observed };
    if (env.poem?.state !== 'refused' || !env.poem.summary.includes('unknown completion poem') || by('Write a poem')) return { ok: false, reason: 'an unknown completion was not refused before spawn', observed };
    return { ok: true, observed };
  } finally {
    rmSync(workdir.runDir, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-GOAL-DELIVERABLE',
  title: 'A batch goal names its deliverable or completion and grows that body — none named stays code · unknown is refused',
  async run(ctx) {
    const r = await batchGoalDeliverable();
    ctx.recorder.event('fleet-batch-goal-deliverable.end', r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: JSON.stringify(r.observed).slice(0, 2000) };
  },
}];
