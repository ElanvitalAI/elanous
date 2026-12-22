// SIM-WORLD fleet · HETERO-M1-WORKGRAPH-RUNTIME — a non-code child-harness body walks its completion's work graph (hetero-body@1).
//   L1 CHILD-WORK-GRAPH: a document goal in a plain folder → the driver picks the work-graph runtime from the real policy, runs
//      `eln graph run <graphs/work/…> --json --input {ask,…}` (content.yaml is missing → the completion's default composition
//      run-research.yaml) → judged by that graph's terminal_status → done with the envelope → elanous/handoff@1 written BEFORE
//      cleanup and received «ready» by the next body. git is never called.
//   L2 (event injection): the handoff copy is changed after the maker handed it over → the receiver answers rework · a goal timeout
//      stop → partial handoff kept with the reason (receiver: rework) · a supervisor stop → no handoff · an unknown deliverable and a
//      code completion are refused at spawn.
// Faked boundaries only: the graph-run process (a stand-in that writes the body's files and prints the run state) · git (throws).
// The driver, the fleet policy, the contract, the work-graph pick and the handoff writer/receiver are real.
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { loadHeteroBodyContract, type HandoffReference } from '../../../kit/hetero-body/contract.js';
import { receiveHandoff } from '../../../worker/child-work-graph.js';
import type { SimWorldScenario } from '../types.js';

type Mode = 'done' | 'hang';
interface Launch {
  command: string[];
  entrance: string | undefined;
}
interface Trial { launches: Launch[]; output: string[]; argv: string[]; gitCalls: number; end: { state: string; reason: string; reply: string } | null; handoff: HandoffReference | null; spawnError: string | null }

async function trial(name: string, params: Record<string, unknown>, mode: Mode, stop?: string, invalidTarget?: boolean): Promise<Trial> {
  const dir = mkdtempSync(join(tmpdir(), `child-work-graph-${name}-`));
  const plain = join(dir, 'plain'); mkdirSync(plain);
  let argv: string[] = []; let gitCalls = 0;
  const launches: Launch[] = [];
  const output: string[] = [];
  const code = params.deliverable === 'code';
  const host: ChildHarnessHost = {
    git(_cwd, args) {
      gitCalls += 1;
      if (!code) throw new Error('no git here (plain folder)');
      if (args[0] === 'rev-parse') return 'synthetic-base';
      if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args.at(-2)!, { recursive: true });
      return '';
    },
    start(a, _cwd, env) {
      argv = [...a];
      launches.push({ command: argv.slice(workdir.eln.argv.length), entrance: env.ELANOUS_HARNESS_ENTRANCE });
      const out = env.ELANOUS_ELAN_ARTIFACTS!;
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'report.brief.md'), '# Brief\n3 organs\n');
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean; pid?: number };
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      // #48674 waits for spawn before returning a handle, even for a hung graph.
      queueMicrotask(() => child.emit('spawn'));
      child.kill = () => { setTimeout(() => child.emit('close', null), 1); return true; };
      if (mode === 'done') setTimeout(() => {
        writeFileSync(join(out, 'report.brief.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'report.brief', kind: 'doc', title: 'brief',
          path: invalidTarget ? 'missing.md' : 'report.brief.md', producedBy: { elan: 'sim', template: 'sim', role: 'writer' }, version: 1, facts: { headline_value: 3 } }));
        const end = code
          ? { runId: 'r-sim', stage: 'no-changes', ok: true, engine: 'graph' }
          : { runId: 'r-sim', status: 'done', path: ['make-doc', 'verify', 'done'] };
        child.stdout.emit('data', Buffer.from(`${JSON.stringify(end)}\n`));
        child.emit('close', 0);
      }, 2);
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
  };
  const driver = createChildHarnessFleetDriver(host, { afterDone: null });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const stateRoot = join(dir, 'state');
  const workdir = resolveElanWorkdirContract({
    ...currentElanWorkdirFacts({ run: name, repo: plain, universe: 'test' }), stateRoot, configDir: stateRoot,
  }, loadElanWorkdirPolicy());
  try {
    let ref: string;
    try { ref = (await driver.spawn({ goal: 'Write a one-page brief', owner: 'sim', params: { repo: plain, workdir, ...params } }, policy, (event) => {
      if (event.kind === 'output') output.push(event.text);
    })).ref; }
    catch (e) { return { launches, output, argv, gitCalls, end: null, handoff: null, spawnError: e instanceof Error ? e.message : String(e) }; }
    if (stop) { await new Promise((r) => setTimeout(r, 5)); await driver.stop!(ref, stop); }
    await driver.cleanup!(ref, policy);
    const end = driver.end(ref);
    const handoff = driver.handoff(ref);
    return { launches, output, argv, gitCalls, end: end ? { state: end.state, reason: end.reason, reply: end.reply } : null, handoff, spawnError: null };
  } finally {
    // the run dir is kept only while the scene reads it — the caller copies what it needs before this returns
    setTimeout(() => { rmSync(workdir.runDir, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); }, 0);
  }
}

export async function childWorkGraph(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const c = loadHeteroBodyContract();
  const t = await trial('l1', { deliverable: 'document' }, 'done');
  const graphArg = t.argv[t.argv.indexOf('run') + 1] ?? '';
  const input = (() => { try { return JSON.parse(t.argv[t.argv.indexOf('--input') + 1] ?? '') as { ask?: string; context?: { workdir?: string } }; } catch { return null; } })();
  const received = t.handoff ? receiveHandoff(c, t.handoff) : null;
  const observed = { argv: t.argv.slice(0, 4), graphArg, ask: input?.ask?.slice(0, 40) ?? null, end: t.end, handoff: t.handoff, received: received?.outcome, gitCalls: t.gitCalls, spawnError: t.spawnError };
  if (t.spawnError) return { ok: false, reason: `spawn refused: ${t.spawnError}`, observed };
  if (!t.argv.includes('graph') || !graphArg.endsWith('graphs/work/run-research.yaml')) return { ok: false, reason: `not the work graph runtime (fallback run-research): ${t.argv.join(' ').slice(0, 160)}`, observed };
  if (!input?.ask?.includes('one-page brief') || !input.context?.workdir) return { ok: false, reason: 'the graph-run input envelope lacks ask/context', observed };
  if (t.end?.state !== 'done') return { ok: false, reason: `the body did not deliver: ${t.end?.state} ${t.end?.reason}`, observed };
  if (t.gitCalls) return { ok: false, reason: `git was called ${t.gitCalls}× in a plain folder`, observed };
  if (!t.handoff || received?.outcome !== 'ready') return { ok: false, reason: `no trusted handoff: ${JSON.stringify(received)}`, observed };
  return { ok: true, observed };
}

export async function childCompletionGraphRouting() {
  const observed: Record<string, unknown> = {};
  const completions = { code: 'code-pr', document: 'content', data: 'artifact', media: 'artifact' };
  const failures: string[] = [];
  for (const [deliverable, completion] of Object.entries(completions)) {
    const t = await trial(`routing-${deliverable}`, { deliverable, completion }, 'done');
    const [launch] = t.launches;
    const door = launch?.command.slice(0, 2);
    const expectedDoor = deliverable === 'code' ? 'self implement' : 'graph run';
    const graphStarts = t.output.filter((line) => line.startsWith('child harness graph run started (')).length;
    const agentTurns = t.output.filter((line) => line.startsWith('child harness turn ')).length;
    const standaloneStarts = t.launches.filter(({ command }) => command.includes('agent')).length;
    observed[deliverable] = {
      completion, door, entrance: launch?.entrance, starts: t.launches.length, graphStarts, agentTurns,
      standaloneStarts, state: t.end?.state, spawnError: t.spawnError,
    };
    if (door?.join(' ') !== expectedDoor || launch?.entrance !== 'fleet-child-harness'
      || t.launches.length !== 1 || graphStarts !== 1 || agentTurns !== 0 || standaloneStarts !== 0
      || t.end?.state !== 'done') failures.push(deliverable);
  }
  return { ok: failures.length === 0, reason: `Unexpected child graph routing for ${failures.join(', ')}`, observed };
}

export async function childWorkGraphPublicationRefusal(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const t = await trial('publish-refused', { deliverable: 'document' }, 'done', undefined, true);
  const observed = { end: t.end, handoff: t.handoff };
  if (t.end?.state !== 'blocked' || t.handoff || !t.end.reason.includes('missing its target file')) {
    return { ok: false, reason: 'fleet completion did not surface the publication refusal', observed };
  }
  return { ok: true, observed };
}

export async function handoffHashMismatch(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const c = loadHeteroBodyContract();
  const t = await trial('hash', { deliverable: 'document' }, 'done');
  if (!t.handoff) return { ok: false, reason: `no handoff to tamper: ${t.end?.reason}`, observed: { end: t.end } };
  appendFileSync(join(t.handoff.manifestPath, '..', 'files', 'report.brief.md'), 'edited after handover\n');
  const r = receiveHandoff(c, t.handoff);
  const observed = { received: r };
  if (r.outcome !== c.salvage.partialOutcome || !r.reasons.some((x) => x.includes('report.brief.md') && x.includes('changed'))) return { ok: false, reason: `a changed file was not sent back: ${JSON.stringify(r)}`, observed };
  return { ok: true, observed };
}

export async function timeoutPartialHandoff(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const c = loadHeteroBodyContract();
  const timeout = await trial('timeout', { deliverable: 'document' }, 'hang', 'goal timeout: 30 min');
  const tr = timeout.handoff ? receiveHandoff(c, timeout.handoff) : null;
  const sup = await trial('supervisor', { deliverable: 'document' }, 'hang', 'supervisor stop: batch aborted');
  const unknown = await trial('unknown', { deliverable: 'hologram' }, 'done');
  const code = await trial('code', { deliverable: 'document', completion: 'code-pr' }, 'done');
  const observed = { timeout: { end: timeout.end, handoff: timeout.handoff, received: tr }, supervisor: { end: sup.end, handoff: sup.handoff },
    unknown: unknown.spawnError, code: code.spawnError, existsAfter: timeout.handoff ? existsSync(timeout.handoff.manifestPath) : false };
  if (!timeout.handoff || tr?.outcome !== c.salvage.partialOutcome || !tr.reasons.some((x) => x.includes('goal timeout'))) return { ok: false, reason: `goal timeout left no partial handoff: ${timeout.end?.reason}`, observed };
  if (sup.handoff || !sup.end?.reply.includes('handoff none')) return { ok: false, reason: `a supervisor stop wrote a handoff: ${sup.end?.reply}`, observed };
  if (!unknown.spawnError?.includes('hologram')) return { ok: false, reason: `an unknown deliverable was not refused: ${unknown.spawnError}`, observed };
  if (!code.spawnError?.includes('code')) return { ok: false, reason: `a code completion ran as a work graph: ${code.spawnError}`, observed };
  return { ok: true, observed };
}

const scene = (id: string, title: string, fn: () => Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }>): SimWorldScenario => ({
  id, title,
  async run(ctx) {
    const r = await fn();
    ctx.recorder.event(`${id.toLowerCase()}.end`, r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: JSON.stringify(r.observed).slice(0, 2000) };
  },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('HETERO-M1-VERBS-DEFAULT-5', 'Code, document, data and media child completions all enter the fleet graph launch path', childCompletionGraphRouting),
  scene('CHILD-WORK-GRAPH', 'A document body walks its work graph in a plain folder and hands its files over with sha256', childWorkGraph),
  scene('CHILD-WORK-GRAPH-HASH-MISMATCH', 'A handed-over file changed after the maker finished — the receiver sends it back for rework', handoffHashMismatch),
  scene('CHILD-WORK-GRAPH-TIMEOUT-PARTIAL', 'A goal timeout keeps a partial handoff · a supervisor stop keeps none · unknown and code work are refused', timeoutPartialHandoff),
];
