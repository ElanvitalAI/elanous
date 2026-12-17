// OP-EMERGENCY-ENQUEUE-GRAPH: `kit:land-enqueue` graph node handler (lazy-loaded) — the steps of graphs/land/op-emergency-enqueue.yaml.
//   facts   → the train's own verdict on one PR (src/land-graph/train/op-enqueue.ts classifyOpEnqueue) · result = OpEnqueueFacts
//   enqueue → the verdict judged AGAIN right before the write (recheckOpEnqueue · #47066 r1 m2: a human may have waited at the hitl
//             node) → the PR's p0 line under the queue's flock (busy = fail · retry the run)
//   verify  → the line reads back with this head
//   autopsy → one `train.op-enqueue-refused` row in the train ledger naming the cause and the next door
// Ports: live = the train (resolveCars · intakeBlockers · the queue drop book, read fail-closed) · tests swap them (setLandEnqueuePorts).
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { InProcessHandlerResult } from '../in-process-registry.js';
import type { OpEnqueueFacts } from '../../land-graph/train/op-enqueue.js';
import { asRecord, asString, type KitNodeRequest } from './shared.js';

export interface LandEnqueuePorts {
  /** the train's current verdict on `pr` (`head` = the head the caller asked for · null = the PR's current head) */
  facts(pr: number, head: string | null): Promise<OpEnqueueFacts>;
  queueFile(): string;
  ledger(row: Record<string, unknown>): void;
  /** the last look INSIDE the queue flock (sync): drop book · land hold · PR head — null = clear (op-enqueue underLockGuard) */
  guard?(facts: OpEnqueueFacts): string | null;
}

/** The external boundaries of the live ports — the train's GitHub / git reads and where the state lives. Everything else (which
 *  reader runs, in what order, fail-closed) is the production assembly below; tests replace only these (#47066 r1d). */
export interface LandEnqueueBoundaries {
  readonly stateRoot: string;
  readonly ledgerFile: string;
  resolve(pr: number): Promise<{ cars: { pr: number; head: string; receipt: string; reviewRequired?: boolean }[]; skipped: import('../../land-graph/train/live.js').ResolveSkip[] }>;
  blockers(cars: readonly { pr: number; head: string; receipt: string }[]): ReadonlyMap<number, string>;
  head(pr: number): string | null;
}

async function liveBoundaries(): Promise<LandEnqueueBoundaries> {
  const live = await import('../../land-graph/train/live.js');
  const { parseLandTrainPolicy } = await import('../../land-graph/train/plan.js');
  const paths = live.livePaths();
  return {
    stateRoot: paths.stateRoot, ledgerFile: paths.ledgerFile,
    resolve: (pr) => live.resolveCars([pr], paths),
    blockers: (cars) => live.diagnoseIntakeBlocks(cars, paths, parseLandTrainPolicy(live.loadLandTrainPolicyFile()).intake.greenReadmitCap),
    head: (pr) => live.readSharedPrHeads(paths, [pr]).get(pr) ?? null,
  };
}

/** The production ports over the given boundaries (live = liveBoundaries()). */
export async function landEnqueuePorts(b: LandEnqueueBoundaries): Promise<LandEnqueuePorts> {
  const op = await import('../../land-graph/train/op-enqueue.js');
  const { landTrainQueuePath } = await import('../../land-graph/train/queue.js');
  const { queueDropFile } = await import('../../land-graph/train/queue-drop.js');
  const { holdsPath } = await import('../../land-graph/land-graph.js');
  const queueFile = () => landTrainQueuePath(b.stateRoot);
  return {
    queueFile,
    ledger(row) {
      mkdirSync(dirname(b.ledgerFile), { recursive: true });
      appendFileSync(b.ledgerFile, `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`);
    },
    async facts(pr, head) {
      const resolved = await b.resolve(pr);
      const blockers = b.blockers(resolved.cars);
      // #47066 r1 m3: an unreadable drop book is a refusal (the drop state is unknown), never «no drops»
      const drops = op.readDropsFailClosed(queueDropFile(queueFile()));
      return op.classifyOpEnqueue({ pr, head, resolved, blockers, drops });
    },
    guard: (f) => op.underLockGuard(f, {
      drops: () => op.readDropsFailClosed(queueDropFile(queueFile())),
      hold: (pr) => op.readHoldFailClosed(holdsPath(b.stateRoot), pr),
      head: (pr) => b.head(pr),
    }),
  };
}

let override: LandEnqueuePorts | null = null;
/** Test seam: the graph runs end to end on fake ports (null = live). */
export function setLandEnqueuePorts(ports: LandEnqueuePorts | null): void { override = ports; }

export async function runLandEnqueueKitNode(req: KitNodeRequest): Promise<InProcessHandlerResult> {
  const op = await import('../../land-graph/train/op-enqueue.js');
  const { fileQueueStore } = await import('../../land-graph/train/queue.js');
  const ports = override ?? await landEnqueuePorts(await liveBoundaries());
  const action = req.normalizedAction;
  const evidence = { executor: 'kit', kit: 'land-enqueue', action };
  if (action === 'facts') {
    const pr = Number(String(req.inputs.pr ?? '').replace(/^#/, ''));
    if (!Number.isSafeInteger(pr) || pr <= 0) return { ok: false, outcome: 'fail', error: 'input pr required', evidence };
    return { ok: true, outcome: 'ok', result: await ports.facts(pr, asString(req.inputs.head) || null), evidence };
  }
  const facts = op.asOpEnqueueFacts(req.inputs.facts);
  if (!facts) return { ok: false, outcome: 'fail', error: 'input facts (the facts node result) required', evidence };
  const queue = fileQueueStore(ports.queueFile());
  const by = asString(req.inputs.by, 'OP') || 'OP';
  if (action === 'enqueue') {
    let now: OpEnqueueFacts;
    try { now = await ports.facts(facts.pr, facts.head); } catch (e) {
      const why = `recheck unreadable (${String(e).slice(0, 120)}) — fail closed`;
      return { ok: true, outcome: 'refused', result: { why, blocked: 'unmeasured' }, evidence };
    }
    const re = op.recheckOpEnqueue(facts, now);
    // a refusal is a named outcome (`refused` → autopsy) carrying its cause, so the autopsy row names it
    if (!re.ok) return { ok: true, outcome: 'refused', result: { why: re.why, blocked: re.facts.blocked, recheck: re.facts }, evidence };
    const w = op.opEnqueueWrite(queue, re.facts, by, ports.guard ? () => ports.guard!(re.facts) : undefined);
    if (!w.ok) return { ok: true, outcome: 'refused', result: { why: w.why }, evidence };
    ports.ledger({ event: 'train.op-enqueue', pr: facts.pr, head: facts.head!.slice(0, 12), by, line: w.line, ...(facts.blocked === 'repeat_cap' ? { approved: 'hitl' } : {}) });
    return { ok: true, outcome: 'ok', result: { line: w.line }, evidence };
  }
  if (action === 'verify') {
    const v = op.opEnqueueVerify(queue, facts);
    return { ok: true, outcome: v.ok ? 'ok' : 'mismatch', result: v, evidence };
  }
  if (action === 'autopsy') {
    // the stage that stopped it: a failed enqueue / verify names its own cause (recheck verdict · lock busy · read-back)
    const failed = asRecord(req.inputs.failed);
    const recheck = op.asOpEnqueueFacts(asRecord(failed.recheck));
    // a recheck that could not be read carries no facts, only its cause word — the row names that cause (unmeasured · infra), never the
    // stale verdict the graph routed on (#47066 r1e should)
    const cause = asString(failed.blocked);
    const base = recheck ?? (cause ? { ...facts, blocked: cause as OpEnqueueFacts['blocked'] } : facts);
    const row = op.opEnqueueAutopsy(base, asString(req.inputs.stage, 'judge') || 'judge', asString(failed.why) || undefined);
    ports.ledger(row);
    return { ok: true, outcome: 'ok', result: row, evidence };
  }
  return { ok: false, outcome: 'fail', error: `unknown action '${action}'`, evidence };
}
