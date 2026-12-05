// HETERO-M2-BODY-HANDLER — `handler:body`: ONE in-process handler through which a graph node picks the body that does its work
// (hetero-body@1 · graphs/contracts/hetero-body.yaml doors · graphs/policies/copilot-goal.yaml bodies).
// S: every body had its own path — copilot drove codex/claude/agy through `eln mission run`, the native body through `eln agent --json`,
//    the fleet through the child-harness driver, ACP only inside self-implement. A graph node could not say «this step: claude-acp».
// C: mission fc77f1aa / 86c6a248 came back «needs-decompose»: no runtime for a non-code child (now #42896) and no shared handoff.
// Q: one handler for all bodies that checks what it receives, runs the body through its existing door and hands over what it made?
// A: this file — body → door (`doorFor` · unknown = refused with the contract line) · the body row (fit · bin) is read from the ONE body
//    list (copilot-goal.yaml bodies) · `handoff_in` is verified BEFORE the body runs (refused → failed · partial → the contract's
//    partial outcome) and exported as the contract's env_in · the body runs through its existing door (mission = `eln mission run` via
//    copilot live · native = `eln agent --json` · acp = the ACP implementer · fleet-child-harness = the child-harness driver) · after
//    the body, what changed in the folder is written as elanous/handoff@1 and the receipt carries the contract's receipt.fields.
//    A body not installed or rate-limited → the next body by copilot fit for the node's kind (each body tried once).
//    Output past the policy's inline line → written to a file and the receipt names its path (the #42575 rule: never truncated).
// 세 얼굴: 관측 = the receipt (part · body · door · ok · artifacts · handoff · runId ⊕ tried) / 판단 근거 = the contract ⊕ the body rows /
//          수복과 인계 = a refused handoff names its file · an unavailable body hands the node to the next body by fit.
import { createHash } from 'node:crypto';
import { accessSync, constants as fsConstants, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  doorFor, loadHeteroBodyContract, verifyHandoffManifest, writeHandoffManifest, type HeteroBodyContract, type HeteroDoor,
} from '../kit/hetero-body/contract.js';
import type { InProcessHandler, InProcessHandlerContext, InProcessHandlerResult } from './in-process-registry.js';

/** One body row of graphs/policies/copilot-goal.yaml bodies (the one body list). */
export interface BodyRow { readonly bin: string | null; readonly fit: Readonly<Record<string, number>> }
/** The handler's knobs from the same policy file. */
export interface BodyHandlerPolicy {
  readonly bodies: Readonly<Record<string, BodyRow>>;
  readonly timeoutMs: number;
  readonly outputInlineMaxBytes: number;
  readonly ignore: readonly string[];
}

export interface BodyDoorRequest {
  readonly body: string;
  readonly door: HeteroDoor;
  readonly goal: string;
  readonly workdir: string;
  readonly artifactsDir: string;
  /** The contract's env_in / env_out for the body (the verified incoming manifest · the body's artifacts dir). */
  readonly env: Readonly<Record<string, string>>;
  /** The verified incoming handoff@1 manifest (null = none). */
  readonly handoffIn: string | null;
  readonly timeoutMs: number;
  readonly runId: string;
  readonly node: string;
  readonly signal?: AbortSignal;
}
export interface BodyDoorResult {
  /** unavailable / rate-limit → the next body by fit · error / timeout → the node fails. */
  readonly ended: 'ok' | 'error' | 'timeout' | 'unavailable' | 'rate-limit';
  readonly text: string;
  /** A door that hands over by itself (the child harness writes its own handoff@1 at its end). */
  readonly handoff?: string | null;
}
export type BodyDoor = (req: BodyDoorRequest) => Promise<BodyDoorResult>;

export interface BodyHandlerDeps {
  readonly contract?: () => HeteroBodyContract;
  readonly policy?: () => BodyHandlerPolicy;
  /** The doors (tests inject fakes) — default: the live doors below. */
  readonly doors?: Partial<Record<HeteroDoor, BodyDoor>>;
  /** Is a body's bin installed — default: PATH lookup. */
  readonly installed?: (bin: string) => boolean;
}

const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const RATE_LIMIT = /\brate[ -]?limit|\b429\b|usage limit|quota exceeded/iu;
// a body whose sign-in is missing or expired cannot run here (12-06 gcp3 live: codex 401 · claude-acp «session has expired») → next body
const SIGNED_OUT = /\b401 Unauthorized|Authentication required|session has expired|auth login|not logged in/iu;

/** Read the body rows ⊕ the handler knobs from graphs/policies/copilot-goal.yaml (every row, the new ones too). */
export function parseBodyHandlerPolicy(text: string): BodyHandlerPolicy {
  const doc = parseYaml(text) as unknown;
  if (!obj(doc) || !obj(doc.bodies) || !obj(doc.drive)) throw new Error('copilot-goal policy: bodies and drive are required');
  const bodies: Record<string, BodyRow> = {};
  for (const [id, row] of Object.entries(doc.bodies)) {
    if (!obj(row) || !obj(row.fit)) throw new Error(`copilot-goal policy: bodies.${id}.fit`);
    const fit: Record<string, number> = {};
    for (const [k, x] of Object.entries(row.fit)) if (typeof x === 'number') fit[k] = x;
    bodies[id] = { bin: str(row.bin), fit };
  }
  const d = doc.drive;
  if (typeof d.part_timeout_ms !== 'number' || typeof d.output_inline_max_bytes !== 'number')
    throw new Error('copilot-goal policy: drive.part_timeout_ms and drive.output_inline_max_bytes are numbers');
  const ignore = Array.isArray(d.ignore) ? d.ignore.map(String) : [];
  return { bodies, timeoutMs: d.part_timeout_ms, outputInlineMaxBytes: d.output_inline_max_bytes, ignore };
}

export function loadBodyHandlerPolicy(): BodyHandlerPolicy {
  const path = process.env.ELANOUS_COPILOT_POLICY ?? join(import.meta.dir, '..', '..', 'graphs', 'policies', 'copilot-goal.yaml');
  return parseBodyHandlerPolicy(readFileSync(path, 'utf8'));
}

const onPath = (bin: string): boolean => (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  .some((d) => { try { accessSync(join(d, bin), fsConstants.X_OK); return true; } catch { return false; } });

/** The body order after `first`: the remaining bodies with a door, best copilot fit for `kind` first (list order breaks ties). */
export function nextBodies(policy: BodyHandlerPolicy, c: HeteroBodyContract, kind: string, first: string): string[] {
  const rest = Object.keys(policy.bodies).filter((b) => b !== first && c.doors[b] !== undefined);
  return [first, ...rest.sort((a, b) => (policy.bodies[b]!.fit[kind] ?? 0) - (policy.bodies[a]!.fit[kind] ?? 0))];
}

type Snap = Map<string, string>;
function snapshot(dir: string, ignore: readonly string[], skip: string): Snap {
  // the copilot folder snapshot (bytes · sha256 · the policy's ignore list) — the same receipt rule copilot writes
  const out: Snap = new Map();
  const walk = (at: string, rel: string) => {
    let names: string[];
    try { names = readdirSync(at); } catch { return; }
    for (const n of names) {
      const r = rel ? `${rel}/${n}` : n;
      const p = join(at, n);
      if (p === skip) continue;
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (!ignore.includes(`${n}/`)) walk(p, r); }
      else if (st.isFile() && !ignore.includes(n)) out.set(r, createHash('sha256').update(readFileSync(p)).digest('hex'));
    }
  };
  walk(dir, '');
  return out;
}

export interface BodyNodeInput {
  readonly body: string;
  readonly goal: string;
  readonly workdir: string;
  readonly artifactsDir: string;
  readonly handoffIn: string | null;
  readonly kind: string;
}

/** The node's input: body · ask|goal · context.workdir (absolute folder) · context.artifacts · handoff_in · kind (fit · default doc). */
export function bodyNodeInput(ctx: Pick<InProcessHandlerContext, 'input' | 'nodeInput'>): BodyNodeInput | { refused: string } {
  const i = obj(ctx.nodeInput) ? { ...(obj(ctx.input) ? ctx.input : {}), ...ctx.nodeInput } : obj(ctx.input) ? ctx.input : {};
  const cx = obj(i.context) ? i.context : {};
  const body = str(i.body);
  const goal = str(i.goal) ?? str(i.ask);
  const workdir = str(cx.workdir) ?? str(i.workdir);
  if (!body) return { refused: 'body node: input.body is required' };
  if (!goal) return { refused: 'body node: input.ask (or goal) is required' };
  if (!workdir || !isAbsolute(workdir) || !existsSync(workdir) || !statSync(workdir).isDirectory()) return { refused: `body node: context.workdir must be an absolute folder (${workdir ?? 'none'})` };
  return { body, goal, workdir, artifactsDir: str(cx.artifacts) ?? join(workdir, 'artifacts'), handoffIn: str(i.handoff_in) ?? str(cx.handoff_in), kind: str(i.kind) ?? 'doc' };
}

export function createBodyHandler(deps: BodyHandlerDeps = {}): InProcessHandler {
  return async (ctx): Promise<InProcessHandlerResult> => {
    const c = (deps.contract ?? loadHeteroBodyContract)();
    const input = bodyNodeInput(ctx);
    if ('refused' in input) return { ok: false, outcome: 'failed', error: input.refused, evidence: { handler: 'body' } };
    const first = doorFor(c, input.body);
    if ('refused' in first) return { ok: false, outcome: 'failed', error: first.refused, evidence: { handler: 'body', body: input.body } };
    // what the node receives is checked BEFORE any body runs (a changed file never reaches a body)
    if (input.handoffIn) {
      const v = verifyHandoffManifest(c, input.handoffIn);
      if (!v.ok) return { ok: false, outcome: 'failed', error: v.refusals.join('; '), evidence: { handler: 'body', body: input.body, handoff_in: input.handoffIn, refusals: v.refusals } };
      if (v.outcome === 'partial') return { ok: true, outcome: c.salvage.partialOutcome,
        result: { part: ctx.nodeId, body: input.body, door: first.door, ok: false, artifacts: [], handoff: null, runId: ctx.runId },
        evidence: { handler: 'body', handoff_in: input.handoffIn, reason: `partial handoff: ${v.manifest.reason ?? 'no reason'}` } };
    }
    const policy = (deps.policy ?? loadBodyHandlerPolicy)();
    const installed = deps.installed ?? onPath;
    const doors = { ...liveDoors, ...deps.doors };
    const env = { ...(input.handoffIn ? { [c.handoff.envIn]: input.handoffIn } : {}), [c.handoff.envOut]: input.artifactsDir };
    mkdirSync(input.artifactsDir, { recursive: true });
    const tried: { body: string; ended: string }[] = [];
    for (const body of nextBodies(policy, c, input.kind, input.body)) {
      const door = c.doors[body]!;
      const row = policy.bodies[body];
      if (!row) { tried.push({ body, ended: 'unavailable' }); continue; }
      if (row.bin && !installed(row.bin)) { tried.push({ body, ended: 'unavailable' }); continue; }
      const before = snapshot(input.workdir, policy.ignore, input.artifactsDir);
      const r = await doors[door]({ body, door, goal: input.goal, workdir: input.workdir, artifactsDir: input.artifactsDir, env, handoffIn: input.handoffIn,
        timeoutMs: policy.timeoutMs, runId: ctx.runId, node: ctx.nodeId, ...(ctx.signal ? { signal: ctx.signal } : {}) });
      const ended = r.ended !== 'error' ? r.ended : RATE_LIMIT.test(r.text) ? 'rate-limit' : SIGNED_OUT.test(r.text) ? 'unavailable' : r.ended;
      tried.push({ body, ended });
      if (ended === 'unavailable' || ended === 'rate-limit') continue;
      const after = snapshot(input.workdir, policy.ignore, input.artifactsDir);
      const artifacts = [...after].filter(([f, h]) => before.get(f) !== h).map(([f]) => f).sort();
      // output past the inline line is never truncated: it is written to a file and the receipt names that path
      const big = Buffer.byteLength(r.text) > policy.outputInlineMaxBytes;
      const outputPath = big ? join(input.artifactsDir, `${ctx.nodeId}.${body}.out.txt`) : null;
      if (outputPath) writeFileSync(outputPath, r.text);
      let handoff = r.handoff ?? null;
      const handoffLines: string[] = [];
      if (ended === 'ok' && !handoff && artifacts.length) {
        const h = writeHandoffManifest(c, { artifactsDir: input.artifactsDir, node: ctx.nodeId, body, sourceDir: input.workdir, files: artifacts });
        if (h.ok) handoff = h.manifestPath; else handoffLines.push(...h.refusals);
      }
      const ok = ended === 'ok' && handoffLines.length === 0;
      return { ok: true, outcome: ok ? 'done' : 'failed',
        result: { part: ctx.nodeId, body, door, ok, artifacts, handoff, runId: ctx.runId,
          ...(outputPath ? { output_path: outputPath } : { text: r.text }) },
        evidence: { handler: 'body', tried, ...(handoffLines.length ? { refusals: handoffLines } : {}), ...(input.handoffIn ? { handoff_in: input.handoffIn } : {}) } };
    }
    return { ok: false, outcome: 'failed', error: `no body could run the node: ${tried.map((t) => `${t.body} ${t.ended}`).join(' · ')}`, evidence: { handler: 'body', tried } };
  };
}

// ---------- the live doors (each reuses the existing path — no second driver) ----------

const handoffBrief = (req: BodyDoorRequest): string => {
  const inn = Object.entries(req.env).map(([k, v]) => `${k}=${v}`).join(' ');
  return `${req.goal}\n\nWork in this folder: ${req.workdir}. Inputs from the previous step and your output folder: ${inn}`;
};

async function copilotPorts() {
  const [{ loadCopilotPolicy }, { liveCopilotPorts }, { effectiveInstanceRoot }] = await Promise.all([
    import('../copilot/goal.js'), import('../copilot/live.js'), import('../instance/resolve.js')]);
  return liveCopilotPorts({ policy: loadCopilotPolicy(), stateRoot: effectiveInstanceRoot() });
}

/** mission (codex · claude · agy) and native (elanous) = the copilot live part runner (`eln mission run` · `eln agent --json`). */
const copilotDoor: BodyDoor = async (req) => {
  const ports = await copilotPorts();
  const r = await ports.runPart({ part: { id: req.node, title: req.node, kind: 'doc', goal: req.goal } as never, body: req.body as never,
    via: req.door === 'native' ? 'native' : 'structured', workdir: req.workdir, brief: handoffBrief(req), attempt: 1, session: null,
    timeoutMs: req.timeoutMs, ...(req.signal ? { signal: req.signal } : {}) }, () => {});
  return { ended: r.ended === 'asks' ? 'error' : r.ended, text: r.text };
};

/** acp (claude-acp) = the ACP implementer (Claude subscription adapter) in the node's folder. */
const acpDoor: BodyDoor = async (req) => {
  const { makeAcpImplementer } = await import('../agent-substrate/acp-implementer.js');
  try {
    const r = await makeAcpImplementer({ worktree: req.workdir, env: { ...process.env, ...req.env }, timeoutMs: req.timeoutMs })(handoffBrief(req));
    return { ended: 'ok', text: r.text };
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return { ended: /ENOENT|not found|spawn/iu.test(m) ? 'unavailable' : 'error', text: m };
  }
};

/** fleet-child-harness = the child-harness driver (its exported API) — the body writes its own handoff@1 at its end. */
const fleetDoor: BodyDoor = async (req) => {
  const [{ createChildHarnessFleetDriver }, { loadWorkerFleetPolicy }, { resolveCurrentElanWorkdir }] = await Promise.all([
    import('../worker/fleet-child-harness.js'), import('../worker/fleet.js'), import('../worker/workdir-contract.js')]);
  const driver = createChildHarnessFleetDriver();
  const policy = loadWorkerFleetPolicy().drivers['child-harness'];
  if (!policy) return { ended: 'unavailable', text: 'worker-fleet policy has no child-harness driver' };
  const workdir = resolveCurrentElanWorkdir({ run: `body-${req.runId}-${req.node}`, repo: req.workdir });
  let ref: string;
  try {
    ref = (await driver.spawn({ goal: req.goal, owner: `graph:${req.runId}`, params: { repo: req.workdir, workdir, deliverable: 'document',
      ...(req.handoffIn ? { handoffIn: req.handoffIn } : {}) } }, policy, () => {})).ref;
  } catch (e) { return { ended: 'error', text: e instanceof Error ? e.message : String(e) }; }
  await driver.cleanup!(ref, policy);
  const end = driver.end(ref);
  const handoff = /handoff (?:partial )?(\S+handoff\.json)/u.exec(end?.reply ?? '')?.[1] ?? null;
  return { ended: end?.state === 'done' ? 'ok' : 'error', text: end?.reply ?? 'no end', handoff };
};

export const liveDoors: Record<HeteroDoor, BodyDoor> = { mission: copilotDoor, native: copilotDoor, acp: acpDoor, 'fleet-child-harness': fleetDoor };

export const bodyHandler: InProcessHandler = createBodyHandler();
