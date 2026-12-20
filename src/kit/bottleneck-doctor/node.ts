import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { brain, livePorts, loadDoctor, observe } from './live.js';
import { chooseWithin, decide, draft, symptomCount, type BrainVerdict, type Candidate, type Draft, type Facts, type NonBindingRed } from './index.js';
import { cycle, doctorHome, handoff, ongoingCandidate, verify, type Episode } from './cycle.js';

interface Context {
  nodeInput: { operation: string };
  input?: { vars?: { stateRoot?: string } };
  outputs: {
    observe?: { facts: Facts };
    rank?: { result: { candidates: Candidate[]; nonBinding?: NonBindingRed } };
    brain?: { candidate?: Candidate; brain?: BrainVerdict };
    judge?: { candidate?: Candidate; draft: Draft | null };
    act?: { report: ReturnType<typeof cycle> };
    verify?: { failed: Episode[] };
  };
}

function readTick(root: string): Record<string, unknown> {
  try { return JSON.parse(readFileSync(join(doctorHome(root), 'last-tick.json'), 'utf8')) as Record<string, unknown>; } catch { return {}; }
}

function writeTick(root: string, value: unknown) {
  mkdirSync(doctorHome(root), { recursive: true });
  writeFileSync(join(doctorHome(root), 'last-tick.json'), JSON.stringify(value));
}

/** BD-BRAIN-BUDGET: the observe stamp keeps the previous report for context but marks it `degraded: tick-incomplete` with its own
 *  `report_at` — 12-10 11:20–12:4x every tick died at brain while the stamp re-dated «ongoing · pregate_waiting» from an hour before,
 *  and the audit read that stale cause as live. A completed tick overwrites the whole file (no `degraded` key). */
export function stampTick(root: string, now: number) {
  const prev = readTick(root);
  // a completed report has no `stage` (the observe stamp and the mid-tick brain note do) — a «brain-failed» final report is completed too
  const completed = typeof prev.at === 'string' && prev.stage === undefined;
  const reportAt = completed ? prev.at as string : typeof prev.report_at === 'string' ? prev.report_at : null;
  // BOTTLENECK-DOCTOR-INCOMPLETE-NOT-CLEAR ①: a tick in flight (or one that dies before its report) is «unmeasured», never the
  // previous «clear» — 12-11 03:46·04:20 a reader saw `degraded: tick-incomplete · outcome: clear` for the ~2 min a tick runs and read
  // «no bottleneck» at lands 10/h. The previous report stays under `previous` for context.
  const previous = completed ? { outcome: prev.outcome ?? null, cause: prev.cause ?? null,
    ...(typeof prev.cause_reason === 'string' ? { cause_reason: prev.cause_reason } : {}) } : prev.previous ?? null;
  writeTick(root, { at: new Date(now).toISOString(), stage: 'observe', degraded: 'tick-incomplete', outcome: 'unmeasured', cause: null,
    missing: ['tick-incomplete'], previous, report_at: reportAt });
}

/** The brain verdict rides into the final report: a deterministic fallback after a brain failure is `degraded: brain-failed`. */
function finalTick(report: unknown, verdict: BrainVerdict | undefined) {
  return verdict === 'brain-failed' && report && typeof report === 'object' ? { ...report, degraded: 'brain-failed' } : report;
}

/** BD-LADDER-EXHAUSTED-ESCALATES: the exhausted cases still open, with their age — the phase readout and the doctor's tick. */
function openExhausted(root: string, at: number): { cause: string; age_min: number }[] {
  try {
    const state = JSON.parse(readFileSync(join(doctorHome(root), 'state.json'), 'utf8')) as { episodes?: { exhausted_requested?: boolean; state?: string; cause_key?: string; opened?: number }[] };
    return (state.episodes ?? []).filter(row => row.exhausted_requested && row.state !== 'verified' && typeof row.cause_key === 'string')
      .map(row => ({ cause: row.cause_key!, age_min: Math.max(0, Math.floor((at - (row.opened ?? at)) / 60_000)) }));
  } catch { return []; }
}

export async function runDoctorNode(context: Context, io = { observe, brain }, config = loadDoctor()) {
  const root = context.input?.vars?.stateRoot ?? elanousStateRoot();
  const { policy } = config;
  const operation = context.nodeInput.operation;
  if (operation === 'observe') {
    // 12-09 10:21 audit: a tick that ends before act/verify (a failed node · a memo path) never rewrote last-tick.json, so a live doctor
    // looked stopped to COS and the nexus watch. Every tick stamps `at` first; the full report overwrites it when the cycle finishes.
    stampTick(root, Date.now());
    return { outcome: 'ok', facts: await io.observe(root, Date.now(), config) };
  }
  const facts = context.outputs.observe?.facts;
  if (!facts) throw new Error('Bottleneck Doctor observation is missing');
  const ports = livePorts(root, facts.at);
  const candidates = context.outputs.rank?.result.candidates ?? [];
  const candidate = context.outputs.brain?.candidate ?? candidates[0];
  switch (operation) {
    case 'brain': {
      const chosen = await chooseWithin(candidates, policy, (grade, options) => io.brain(config, grade, options));
      if (chosen.brain === 'brain-failed') writeTick(root, { ...readTick(root), stage: 'brain', degraded: 'brain-failed', brain_asks: chosen.asks });
      return { outcome: 'ok', candidate: chosen.candidate, brain: chosen.brain };
    }
    case 'judge': {
      const prescription = draft(candidate, facts.at, policy);
      if (prescription && (!prescription.owner.trim() || !Number.isFinite(Date.parse(prescription.due_at)) || !prescription.verify.trim())) {
        throw new Error('Prescription must have an owner, a due time and a verification expression');
      }
      return { outcome: 'ok', candidate, draft: prescription };
    }
    case 'act': {
      const judged = context.outputs.judge;
      if (!judged) throw new Error('Prescription judgment is missing');
      return { outcome: 'ok', report: cycle(root, facts, judged.candidate, judged.draft, policy, ports, context.outputs.rank?.result.nonBinding) };
    }
    case 'verify': {
      // Each registered tick observes again. Due dates do not keep an execution open between ticks.
      const symptom = (cause: string) => {
        const row = config.risk.bottlenecks.find(candidate => candidate.id === cause);
        return row ? symptomCount(row, facts.risk) : null;
      };
      const failed = verify(root, facts, policy, ports, symptom);
      const report = context.outputs.act?.report;
      if (!report) throw new Error('Prescription cycle report is missing');
      const open = openExhausted(root, facts.at);
      const withOpen = report && typeof report === 'object' ? { ...report, ...(open.length ? { open } : { open: undefined }) } : report;
      if (!failed.length) writeTick(root, finalTick(withOpen, context.outputs.brain?.brain));
      return { outcome: failed.length ? 'handoff' : 'ok', failed };
    }
    case 'human': {
      handoff(root, context.outputs.verify?.failed ?? [], ports);
      const open = openExhausted(root, facts.at);
      const report = context.outputs.act?.report;
      writeTick(root, finalTick(report && typeof report === 'object' ? { ...report, ...(open.length ? { open } : {}) } : report, context.outputs.brain?.brain));
      return { outcome: 'ok' };
    }
    default:
      throw new Error(`Unknown Bottleneck Doctor node ${operation}`);
  }
}

export async function runDoctorKit(action: string, inputs: Readonly<Record<string, unknown>>, defaultRoot: string) {
  const root = typeof inputs.stateRoot === 'string' ? inputs.stateRoot : defaultRoot;
  if (action !== 'rank' || !inputs.facts || typeof inputs.facts !== 'object') {
    return { ok: false, outcome: 'fail', error: 'Bottleneck Doctor rank requires observed facts' };
  }
  const { policy, risk, targets, owners } = loadDoctor();
  const ranked = decide(inputs.facts as Facts, policy, risk, targets, owners);
  const ongoing = ongoingCandidate(root, ranked.candidates);
  return {
    ok: true,
    outcome: 'ok',
    result: ongoing ? { ignite: false, candidates: [ongoing] } : ranked,
  };
}

/** The resident's manual tick uses the same declared graph as the trigger registry. */
export async function runDoctorGraph(root: string): Promise<ReturnType<typeof cycle>> {
  const { runGraph } = await import('../../graph-runner/runner.js');
  const graph = resolve(import.meta.dir, '../../../graphs/triggers/bottleneck-doctor.yaml');
  const result = await runGraph(graph, {
    input: { vars: { stateRoot: root } }, deps: { root }, pinChildUniverse: true, quiet: true,
  });
  if (result.status !== 'done') throw new Error(`Bottleneck Doctor graph ${result.status}`);
  return JSON.parse(readFileSync(join(doctorHome(root), 'last-tick.json'), 'utf8')) as ReturnType<typeof cycle>;
}

if (import.meta.main) {
  try {
    const path = process.env.ELANOUS_GRAPH_CONTEXT;
    if (!path) throw new Error('Bottleneck Doctor requires graph context');
    console.log(JSON.stringify(await runDoctorNode(JSON.parse(readFileSync(path, 'utf8')) as Context)));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: String(error) }));
    process.exitCode = 1;
  }
  // BD-BRAIN-BUDGET: a brain ask abandoned at the budget may leave its ACP child (agy · claude-agent-acp) open — the node's answer is
  // already printed, so the process ends now instead of waiting the recipe timeout out on that handle.
  process.exit();
}
