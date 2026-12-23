// SIM-WORLD supervisors · CHILD-HARNESS-VERB-UNITS — a child-harness body runs ONE non-code verb unit (research · make-doc · verify ·
// execute) as its whole work, not only a code PR or a completion composition.
//   L1: batch goals {verb: research|make|verify|execute} go through runFleetBatch → the REAL child-harness driver → the work-graph
//       runtime walking graphs/units/verbs/<unit>.yaml in a plain folder (make = its document variant) → the unit's ledger answer
//       is filed as the body's envelope → done with an elanous/handoff@1 manifest · git never called. The goal JSON the remote
//       dispatch sends (`eln fleet batch --goals-file -`) keeps its verb.
//   L2 edges: an unknown verb · a verb next to a completion are refused before spawn · a unit ending at `rework` is not done ·
//       a done unit that left no result is not done even when another envelope sits in its artifacts dir.
// Faked boundaries only: the child process (the stand-in walks the SAME unit file with the real runGraph · node recipes and the
// execute handler answer synthetically) · git (throws). Batch, kind resolution (live policies + shipped verb catalog), driver,
// unit pick, terminal judgement, the receipt and the handoff are real. No shadow mode.
import { EventEmitter } from 'node:events';
import type { ChildProcess, ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { PassThrough } from 'node:stream';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import { runGraph } from '../../../graph-runner/runner.js';
import type { InProcessHandler } from '../../../graph-runner/in-process-registry.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { loadBatchBodyKinds, loadFleetBatchPolicy, runFleetBatch, type BatchGoal, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { resolveCurrentElanWorkdir } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';

interface Seen { goal: string; params: Record<string, unknown>; graph: string; input: Record<string, unknown> | null; gitCalls: number; runLedger: string | null }

export async function childHarnessVerbUnits(researchOnly = false): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const dir = mkdtempSync(join(tmpdir(), 'child-harness-verb-units-'));
  const plain = join(dir, 'plain'); mkdirSync(plain);
  const seen: Seen[] = [];
  let current: Seen | null = null;
  const host: ChildHarnessHost = {
    git() { if (current) current.gitCalls += 1; throw new Error('no git here (plain folder)'); },
    start(argv, _cwd, env) {
      const me = current!;
      me.graph = argv[argv.indexOf('run') + 1] ?? '';
      me.input = JSON.parse(argv[argv.indexOf('--input') + 1] ?? 'null') as Record<string, unknown> | null;
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.kill = () => { setTimeout(() => child.emit('close', null), 1); return true; };
      const rework = me.goal.includes('[rework]');
      const silent = me.goal.includes('[no-answer]');
      // a unit that answers nothing while some other envelope sits in the body's artifacts dir
      if (silent) {
        const out = env.ELANOUS_ELAN_ARTIFACTS!; mkdirSync(out, { recursive: true });
        writeFileSync(join(out, 'other.md'), '# other\n');
        writeFileSync(join(out, 'other.note.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'other.note', kind: 'doc', title: 'other',
          path: 'other.md', producedBy: { elan: 'sim', template: 'sim', role: 'writer' }, version: 1, facts: {} }));
      }
      const answer = silent ? { evidence: { by: 'sim' } } : { result: { verb: me.params.verb, note: 'synthetic unit effect' }, evidence: { by: 'sim' } };
      const handler: InProcessHandler = async () => ({ ok: true, outcome: rework ? 'rework' : 'done', ...answer, undo: { none: true } });
      void (async () => {
        try {
          const run = await runGraph(me.graph, { input: me.input ?? {}, quiet: true, deps: {
            root: env.ELANOUS_STATE_DIR!,
            inProcessHandlers: { 'ta-execute': handler, 'ta-decide': handler, 'ta-remember': handler },
            runBash: async (recipe) => {
              const outcome = rework ? 'rework' : recipe.includes('verify-envelope') ? 'gate' : recipe.includes('verify-stage.ts') ? 'pass' : 'done';
              return { exitCode: 0, stderr: '', stdout: `${JSON.stringify({ outcome, ...answer })}\n` };
            },
          } });
          me.runLedger = join(env.ELANOUS_STATE_DIR!, 'graph-runs', run.graphId, `${run.runId}.json`);
          child.stdout.emit('data', Buffer.from(`${JSON.stringify({ graphId: run.graphId, runId: run.runId, status: run.status, path: run.path })}\n`));
          child.emit('close', me.goal.includes('[process-failed]') ? 7 : 0);
        } catch (e) {
          child.stderr.emit('data', Buffer.from(String(e))); child.emit('close', 1);
        }
      })();
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
  };
  const driver = createChildHarnessFleetDriver(host, { afterDone: null });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const workdir = resolveCurrentElanWorkdir({ run: `sim-verb-units-${process.pid}-${Date.now()}`, repo: plain });
  const receipts: Record<string, unknown> = {};
  const byRef = new Map<string, Seen>();
  const fleet: RunFleetBatchInput['fleet'] = {
    async spawn(req) {
      current = { goal: req.goal!, params: { ...(req.params ?? {}) }, graph: '', input: null, gitCalls: 0, runLedger: null };
      seen.push(current);
      try {
        const { ref } = await driver.spawn({ goal: req.goal!, owner: 'sim', params: { ...(req.params ?? {}), workdir } }, policy, () => {});
        byRef.set(ref, current);
        return { ok: true, workerId: ref, driver: 'child-harness', selection: null };
      } catch (e) { const why = e instanceof Error ? e.message : String(e); return { ok: false, refused: why, selection: null }; }
    },
    async collect(id) {
      for (let i = 0; i < 400 && !driver.end(id); i += 1) await new Promise((r) => setTimeout(r, 5));
      const h = driver.handoff?.(id) ?? null;
      const goalId = goals.find((g) => g.goal === byRef.get(id)?.goal)?.id;
      if (h && goalId) {
        const manifest = JSON.parse(readFileSync(h.manifestPath, 'utf8')) as { files?: { path: string }[] };
        receipts[goalId] = manifest.files?.map((f) => f.path) ?? [];
      }
      await driver.cleanup!(id, policy);
      const end = driver.end(id);
      return { workerId: id, state: end?.state === 'done' ? 'done' as const : 'failed' as const, final: true, result: { ok: end?.state === 'done', summary: `${end?.state} · ${end?.reason ?? ''}` }, tail: null,
        cleanup: { salvaged: [], removed: [], left: [] } };
    },
    async stop() { return { ok: true, detail: 'stopped' }; },
  };
  const goals: BatchGoal[] = [
    { id: 'research', goal: 'Find three sources on spot VM pricing', verb: 'research' },
    { id: 'make', goal: 'Write a one-page brief', verb: 'make' },
    { id: 'verify', goal: 'Check the brief against the sources', verb: 'verify' },
    { id: 'execute', goal: 'Revive the retired probe trigger', verb: 'execute' },
    { id: 'rework', goal: 'Revive a trigger whose undo plan needs another pass [rework]', verb: 'execute' },
    { id: 'silent', goal: 'Revive a trigger and report nothing [no-answer]', verb: 'execute' },
    { id: 'crashed', goal: 'Check a child that failed after its terminal [process-failed]', verb: 'verify' },
    { id: 'dance', goal: 'Dance', verb: 'dance' },
    { id: 'both', goal: 'Research and report', verb: 'research', completion: 'research-report' },
  ];
  try {
    const batchHost = { hostname: 'sim', totalRamMb: 32768, freeRamMb: 32768, cpus: 1, load1: 0 };
    // the remote dispatch sends each goal as JSON to `eln fleet batch --goals-file -` on the worker — the verb must survive that door
    const wire = parseGoalsText(JSON.stringify([goals[0]]))[0];
    const out = await runFleetBatch({ goals: (researchOnly ? goals.slice(0, 1) : goals).map((g): BatchGoal => (g.id === 'research' ? { ...g, ...(wire?.verb ? { verb: wire.verb } : {}) } : g)), kind: 'child-harness', fleet, params: { repo: plain }, bodyKinds: await loadBatchBodyKinds(),
      host: batchHost,
      policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true } });
    const env = Object.fromEntries(out.envelopes.map((e) => [e.id, { state: e.state, summary: e.summary.slice(0, 240) }]));
    const by = (id: string) => seen.find((s) => s.goal === goals.find((g) => g.id === id)!.goal);
    const unitOf = (s: Seen | undefined) => (s?.graph ? relative(process.cwd(), s.graph) : '');
    const observed = { wireVerb: wire?.verb ?? null, env, receipts,
      units: Object.fromEntries(['research', 'make', 'verify', 'execute', 'rework'].map((id) => [id, { graph: unitOf(by(id)), git: by(id)?.gitCalls, input: Object.keys(by(id)?.input ?? {}) }])),
      spawned: seen.map((s) => s.goal.slice(0, 30)) };
    // Replay the real batch output through the production remote transport; only SSH and its exit status are replaced.
    // A worker can print a complete receipt and then fail (for example, cleanup fails after the JSON is printed).
    const remoteResult = async (code: number) => {
      let sent: unknown;
      const remote = liveBatchRemote('', loadFleetBatchPolicy().goalTimeoutMin * 60_000, { artifactRoot: join(dir, 'remote'), exec: () => {
        const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
        const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, kill: () => true });
        stdin.once('data', (bytes: Buffer) => {
          sent = JSON.parse(bytes.toString());
          stdout.write(JSON.stringify({ ...out, envelopes: [out.envelopes.find(e => e.id === 'research')] }));
          stdout.end(); stderr.end();
          queueMicrotask(() => child.emit('close', code));
        });
        return child as unknown as ChildProcessWithoutNullStreams;
      } });
      const result = await remote.run(batchHost.hostname, goals[0]!);
      return { result, sent };
    };
    const remoteOk = await remoteResult(0);
    const remoteFailed = await remoteResult(1);
    Object.assign(observed, { remote: { remoteOk, remoteFailed } });
    if (remoteOk.result.state !== 'finished' || remoteOk.result.envelope.state !== 'done'
      || !Array.isArray(remoteOk.sent) || remoteOk.sent[0]?.verb !== 'research')
      return { ok: false, reason: 'remote transport did not carry the completed research batch', observed };
    if (remoteFailed.result.state !== 'finished' || remoteFailed.result.envelope.state !== 'failed'
      || !remoteFailed.result.envelope.summary.includes('exited 1'))
      return { ok: false, reason: 'a failed remote process was counted as done', observed };
    if (wire?.verb !== 'research') return { ok: false, reason: 'the goal JSON the remote dispatch sends dropped its verb', observed };
    const units = { research: 'research.yaml', make: 'make-doc.yaml', verify: 'verify.yaml', execute: 'execute.yaml' } as const;
    for (const [id, file] of Object.entries(units)) {
      if (researchOnly && id !== 'research') continue;
      const s = by(id);
      if (!s?.graph.endsWith(`graphs/units/verbs/${file}`)) return { ok: false, reason: `verb goal ${id} did not walk its unit graphs/units/verbs/${file}`, observed };
      if (env[id]?.state !== 'done') return { ok: false, reason: `verb goal ${id} did not end done`, observed };
      if (s.gitCalls) return { ok: false, reason: `verb goal ${id} called git — a verb body is plain`, observed };
      if (!(receipts[id] as string[] | undefined)?.includes(`verb.${id}.json`)) return { ok: false, reason: `verb goal ${id} handed over no verb.${id}.json result`, observed };
    }
    if (Object.keys(by('research')!.input ?? {}).join(',') !== 'ask') return { ok: false, reason: 'the research unit got inputs it does not declare', observed };
    if (researchOnly) return { ok: true, observed };
    if (env.crashed?.state === 'done' || !env.crashed?.summary.includes('exit 7')) return { ok: false, reason: 'a failed child exit was counted as done or lost its exit reason', observed };
    if (env.rework?.state === 'done') return { ok: false, reason: 'a unit that ended at rework was judged done', observed };
    if (env.silent?.state === 'done') return { ok: false, reason: 'a unit that left no result was judged done on another envelope', observed };
    if (env.dance?.state !== 'refused' || !env.dance.summary.includes('unknown verb dance') || by('dance')) return { ok: false, reason: 'an unknown verb was not refused before spawn', observed };
    if (env.both?.state !== 'refused' || by('both')) return { ok: false, reason: 'a verb next to a completion was not refused before spawn', observed };
    return { ok: true, observed };
  } finally {
    for (const s of seen) if (s.runLedger && existsSync(s.runLedger)) rmSync(s.runLedger, { force: true });
    rmSync(workdir.runDir, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-VERB-UNITS',
  title: 'A child-harness body runs one non-code verb unit (research · make-doc · verify · execute) to done with its result handed over',
  async run(ctx) {
    const r = await childHarnessVerbUnits();
    ctx.recorder.event('child-harness-verb-units.end', r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: JSON.stringify(r.observed).slice(0, 2000) };
  },
}];
