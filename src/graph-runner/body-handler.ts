import { subagentTimeoutBudget, watchSubagentTimeout, type SubagentTimeoutReason, type TimeoutClock } from '../agent/subagent-timeout.js';
import { debug } from '../debug/log.js';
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
import { superviseSubagent } from './subagent-watchdog.js';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, closeSync, constants as fsConstants, existsSync, fstatSync, openSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, normalize } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  doorFor, fallbackEnvelopes, handoffPaths, loadHeteroBodyContract, parseHandoffReference, probeReasonOf, type HandoffReference, verifyHandoffManifest, writeHandoffManifest, type HeteroBodyContract, type HeteroDoor,
} from '../kit/hetero-body/contract.js';
import { parseArtifactEnvelope } from '../kit/elan-organ/artifact.js';
import { resolveUnitInputBinding } from './runner/subgraph.js';
import type { InProcessHandler, InProcessHandlerContext, InProcessHandlerResult } from './in-process-registry.js';

/** One body row of graphs/policies/copilot-goal.yaml bodies (the one body list). */
export interface BodyRow { readonly bin: string | null; readonly fit: Readonly<Record<string, number>> }
/** The handler's knobs from the same policy file. */
export interface BodyHandlerPolicy {
  readonly bodies: Readonly<Record<string, BodyRow>>;
  readonly timeoutMs: number;
  readonly outputInlineMaxBytes: number;
  readonly ignore: readonly string[];
  readonly rootIgnore?: readonly string[];
}

export interface BodyDoorRequest {
  readonly verb?: string;
  readonly size?: string;
  readonly body: string;
  readonly door: HeteroDoor;
  readonly goal: string;
  readonly workdir: string;
  readonly artifactsDir: string;
  /** The contract's env_in / env_out for the body (the verified incoming manifest · the body's artifacts dir). */
  readonly env: Readonly<Record<string, string>>;
  /** The verified incoming handoff@1 manifest (null = none). */
  readonly handoffIn: string | null;
  readonly handoffRef: HandoffReference | null;
  readonly timeoutMs: number;
  readonly runId: string;
  readonly node: string;
  readonly signal?: AbortSignal;
  readonly focusedTest?: string;
  /** Trusted, pinned verb capability. No general tool inheritance for this request. */
  readonly verbTools?: {
    specs: import('../llm/tool-spec.js').LLMToolSpec[];
    dispatch: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  };
}
export interface BodyDoorResult {
  readonly abortReason?: SubagentTimeoutReason;
  /** unavailable / rate-limit / timeout → the next body by fit · error → the node fails. */
  readonly ended: 'ok' | 'error' | 'timeout' | 'unavailable' | 'rate-limit';
  readonly text: string;
  /** A door that hands over by itself (the child harness writes its own handoff@1 at its end). */
  readonly handoff?: HandoffReference | null;
  /** The BODY's own sign-in failed (set by the door only from the body's own start/protocol error — never from the work's text). */
  readonly signedOut?: boolean;
  /** Supervisor receipts are observations, never child deliverables. */
  readonly diagnostics?: readonly string[];
}
export type BodyDoor = (req: BodyDoorRequest) => Promise<BodyDoorResult>;

export interface BodyHandlerDeps {
  readonly contract?: () => HeteroBodyContract;
  readonly policy?: () => BodyHandlerPolicy;
  /** The doors (tests inject fakes) — default: the live doors below. */
  readonly doors?: Partial<Record<HeteroDoor, BodyDoor>>;
  /** Is a body's bin installed — default: PATH lookup. */
  readonly installed?: (bin: string) => boolean;
  /** The fallback weight of each body now (mix.yaml body_fallback × the payer's pace factor) — default: the live mix · null = fit only. */
  readonly fallbackWeights?: () => Readonly<Record<string, number>> | null;
}

const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
// HETERO-BODY-PROBE-WHY: the reason phrases live in the contract (probe_reasons) — rate-limit · not-logged-in · not-installed ·
// handshake-mismatch · env-missing. A body whose sign-in / bin / protocol / env is missing cannot run here (12-06 gcp3: codex 401 ·
// msb1: claude «session has expired» · agy «Authentication required») → next body. The phrase alone is not the body's signal (a target
// service the work called answers «Authentication required» too): the door sets `signedOut` only when the body failed BEFORE any work
// ran (mission: no tool turn · acp: a protocol error, not the agent's reply).
let shipped: HeteroBodyContract | null = null;
const shippedContract = (): HeteroBodyContract => (shipped ??= loadHeteroBodyContract());

/** Did the body fail at its own start (sign-in · bin · handshake · env)? Only a body that ran no work turn can say so (its text is then
 *  the body CLI's, not the task's). */
export function bodySignedOut(r: { ended: string; text: string; workTurns: number }, c: HeteroBodyContract = shippedContract()): boolean {
  return r.ended === 'error' && r.workTurns === 0 && probeReasonOf(c, r.text)?.startFailure === true;
}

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
  const rootIgnore = Array.isArray(d.body_root_ignore) ? d.body_root_ignore.filter((v): v is string => typeof v === 'string' && /^[\w.-]+\/$/.test(v)) : [];
  return { bodies, timeoutMs: d.part_timeout_ms, outputInlineMaxBytes: d.output_inline_max_bytes, ignore, rootIgnore };
}

export function loadBodyHandlerPolicy(): BodyHandlerPolicy {
  const path = process.env.ELANOUS_COPILOT_POLICY ?? join(import.meta.dir, '..', '..', 'graphs', 'policies', 'copilot-goal.yaml');
  return parseBodyHandlerPolicy(readFileSync(path, 'utf8'));
}

/** The files the top-level envelopes of a folder name (unreadable / malformed envelopes name nothing). */
function coveredTargets(dir: string): Set<string> {
  const out = new Set<string>();
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith('.artifact.json')); } catch { return out; }
  for (const n of names) {
    // no-follow ⊕ regular file only (review r1 must): a symlinked envelope, a FIFO or a device never gets read here — it names nothing
    let fd: number | null = null;
    try {
      fd = openSync(join(dir, n), fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
      if (!fstatSync(fd).isFile()) continue;
      const e = parseArtifactEnvelope(readFileSync(fd, 'utf8'));
      if ('envelope' in e) out.add(normalize(e.envelope.path));
    } catch { /* names nothing */ } finally { if (fd !== null) try { closeSync(fd); } catch { /* closed */ } }
  }
  return out;
}

const onPath = (bin: string): boolean => (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  .some((d) => { try { accessSync(join(d, bin), fsConstants.X_OK); return true; } catch { return false; } });

/** The body order after `first`: the remaining bodies with a door — the higher fallback weight first (mix.yaml body_fallback × pace ·
 *  대표 12-06 13:2x «codex 구독을 먼저 쓰면 안정적»), then the best copilot fit for `kind` (list order breaks ties). No weights = fit only. */
export function nextBodies(policy: BodyHandlerPolicy, c: HeteroBodyContract, kind: string, first: string, weights: Readonly<Record<string, number>> | null = null): string[] {
  const rest = Object.keys(policy.bodies).filter((b) => b !== first && c.doors[b] !== undefined);
  return [first, ...rankBodyRows(policy, kind, rest, weights)];
}

export function bodyFitScore(policy: BodyHandlerPolicy, kind: string, body: string, pace = 1): number {
  return (policy.bodies[body]?.fit[kind] ?? 0) * pace;
}

export function rankBodyRows(
  policy: BodyHandlerPolicy, kind: string, bodies: readonly string[],
  weights: Readonly<Record<string, number>> | null, pace?: Readonly<Record<string, number>>,
): string[] {
  const weight = (body: string) => weights?.[body] ?? 0;
  const fit = (body: string) => bodyFitScore(policy, kind, body, pace?.[body]);
  return [...bodies].sort((a, b) => {
    const fallback = weight(b) - weight(a);
    const suitability = fit(b) - fit(a);
    return pace ? suitability || fallback : fallback || suitability;
  });
}

/** The payer aliases in the same fallback row that supplies the weights. */
export function bodyFallbackPayers(raw: unknown): Record<string, string> {
  const row = obj(raw) && obj(raw.body_fallback) ? raw.body_fallback : null;
  return row && obj(row.payers)
    ? Object.fromEntries(Object.entries(row.payers).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    : {};
}

function readBodyMix(): unknown {
  const mix = require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js');
  return parseYaml(readFileSync(mix.llmMixPath(), 'utf8'));
}

export function loadBodyFallbackPayers(): Record<string, string> {
  return bodyFallbackPayers(readBodyMix());
}

/** mix.yaml body_fallback (weight per body ⊕ its payer) × the payer's live pace factor (at_cap 0 · hot ½ …) — null = no row (fit only). */
export function parseBodyFallback(raw: unknown, factors: Readonly<Record<string, number>>): Record<string, number> | null {
  const row = obj(raw) && obj(raw.body_fallback) ? raw.body_fallback : null;
  if (!row || !obj(row.weights)) return null;
  const payers = bodyFallbackPayers(raw);
  const out: Record<string, number> = {};
  for (const [b, v] of Object.entries(row.weights)) {
    if (typeof v !== 'number' || v < 0) continue;
    const p = typeof payers[b] === 'string' ? payers[b] as string : null;
    out[b] = v * (p ? factors[p] ?? 1 : 1);
  }
  return out;
}

/** The shipped mix.yaml body_fallback row × the given payer factors ({} = base weights) — null = no row / unreadable (fit order). */
export function mixBodyFallback(factors: Readonly<Record<string, number>>): Record<string, number> | null {
  try {
    return parseBodyFallback(readBodyMix(), factors);
  } catch { return null; } // never a block
}

export function liveFallbackWeights(): Record<string, number> | null {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mix = require('../kit/resource-facts/llm-mix.js') as typeof import('../kit/resource-facts/llm-mix.js');
  try {
    return mixBodyFallback(mix.livePacing()?.factors ?? {});
  } catch (e) { if (e instanceof mix.MixLoadError) throw e; return null; }
}

type Snap = Map<string, string>;
function snapshot(dir: string, { ignore, rootIgnore }: BodyHandlerPolicy, skip: readonly string[]): Snap {
  // the copilot folder snapshot (bytes · sha256 · the policy's ignore list) — the same receipt rule copilot writes
  const out: Snap = new Map();
  const walk = (at: string, rel: string) => {
    let names: string[];
    try { names = readdirSync(at); } catch { return; }
    for (const n of names) {
      const r = rel ? `${rel}/${n}` : n;
      const p = join(at, n);
      if (skip.includes(p)) continue;
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) {
        if (!rel && rootIgnore?.includes(`${n}/`)) continue;
        if (!ignore.includes(`${n}/`)) walk(p, r);
      } else if (st.isFile() && !ignore.includes(n)) out.set(r, createHash('sha256').update(readFileSync(p)).digest('hex'));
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
  const handoffIn = str(i.handoff_in) ?? str(cx.handoff_in);
  return { body, goal, workdir, artifactsDir: str(cx.artifacts) ?? join(workdir, 'artifacts'), handoffIn, kind: str(i.kind) ?? 'doc' };
}

/** The receipt's reason for a try that did not end ok: the door's first non-empty line (a reply often starts with a blank line),
 *  at most 300 characters including the «…» that marks a cut. */
export function tryReason(text: string, c?: HeteroBodyContract): string {
  const first = text.split('\n').map((l) => l.trim()).find(Boolean) ?? '(the door gave no text)';
  // HETERO-BODY-PROBE-WHY: the class (contract probe_reasons, read over the whole text) heads the line — «not-logged-in: …»
  const cls = c ? probeReasonOf(c, text)?.class ?? null : null;
  const line = cls ? `${cls}: ${first}` : first;
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

export function createBodyHandler(deps: BodyHandlerDeps = {}): InProcessHandler {
  return async (ctx): Promise<InProcessHandlerResult> => {
    const c = (deps.contract ?? loadHeteroBodyContract)();
    const node = obj(ctx.nodeInput) ? ctx.nodeInput : {};
    const verdict = node.verdict === true;
    const focusedTest = node.focused_test === true;
    const handoffFrom = str(node.handoff_from);
    const handoff = handoffFrom ? resolveUnitInputBinding(handoffFrom, ctx.outputs) : undefined;
    if (handoffFrom && !str(handoff)) {
      return { ok: false, outcome: 'failed', error: 'Required upstream handoff is missing', evidence: { handler: 'body' } };
    }
    const input = bodyNodeInput({ input: ctx.input, nodeInput: { ...node, ...(handoffFrom ? { handoff_in: handoff } : {}) } });
    if ('refused' in input) return { ok: false, outcome: 'failed', error: input.refused, evidence: { handler: 'body' } };
    const runContext = obj(ctx.input) && obj(ctx.input.context) ? ctx.input.context : {};
    const testPath = focusedTest ? str(runContext.focused_test) : null;
    if (focusedTest && (!testPath || !/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.test\.[cm]?[jt]sx?$/.test(testPath))) {
      return { ok: false, outcome: 'failed', error: 'Provide a relative focused test path in context.focused_test', evidence: { handler: 'body' } };
    }
    const supervision = node.supervision_from;
    if (supervision !== undefined && (!Array.isArray(supervision) || supervision.some(ref => typeof ref !== 'string'))) {
      return { ok: false, outcome: 'failed', error: 'supervision_from must be a list of output references', evidence: { handler: 'body' } };
    }
    const observed = Array.isArray(supervision) ? supervision.map(ref => resolveUnitInputBinding(ref, ctx.outputs)) : [];
    if (observed.some(value => value === undefined)) {
      return { ok: false, outcome: 'failed', error: 'Required supervision evidence is missing', evidence: { handler: 'body' } };
    }
    const evidence = observed.length ? `\nPrior stage evidence: ${JSON.stringify(observed)}` : '';
    const goal = focusedTest
      ? `Run bun test ./${testPath} against the implementation in the verified handoff. Reply with exactly PASS if the test ran and passed, or FAIL otherwise.`
      : verdict
        ? `Review the verified handoff against this goal without editing any files: ${input.goal}${evidence}\nReply with exactly PASS or FAIL.`
        : input.goal;
    const first = doorFor(c, input.body);
    if ('refused' in first) return { ok: false, outcome: 'failed', error: first.refused, evidence: { handler: 'body', body: input.body } };
    // what the node receives is checked BEFORE any body runs (a changed file never reaches a body)
    let incoming: { ref: HandoffReference; verified: Extract<ReturnType<typeof verifyHandoffManifest>, { ok: true }> } | null = null;
    if (input.handoffIn) {
      // Use the runner's prior outputs for this run as the publication record.
      const receipt = Object.values(ctx.outputs).find((output) => obj(output) && obj(output.result)
        && output.result.runId === ctx.runId && output.result.handoff === input.handoffIn);
      const ref = obj(receipt) && obj(receipt.result) ? parseHandoffReference(receipt.result.handoff_ref) : null;
      if (!ref || ref.manifestPath !== input.handoffIn) {
        return { ok: false, outcome: 'failed', error: 'incoming handoff has no publication record in this run',
          evidence: { handler: 'body', handoff_in: input.handoffIn } };
      }
      const v = verifyHandoffManifest(c, ref.artifactsDir, ref.manifestPath, ref.manifestSha256);
      if (!v.ok) return { ok: false, outcome: 'failed', error: v.refusals.join('; '), evidence: { handler: 'body', body: input.body, handoff_in: input.handoffIn, refusals: v.refusals } };
      if (v.outcome === 'partial') return { ok: true, outcome: c.salvage.partialOutcome,
        result: { part: ctx.nodeId, body: input.body, door: first.door, ok: false, artifacts: [], handoff: null, runId: ctx.runId },
        evidence: { handler: 'body', handoff_in: input.handoffIn, reason: `partial handoff: ${v.manifest.reason ?? 'no reason'}` } };
      incoming = { ref, verified: v };
    }
    const policy = (deps.policy ?? loadBodyHandlerPolicy)();
    const installed = deps.installed ?? onPath;
    const doors = { ...liveDoors, ...deps.doors };
    mkdirSync(input.artifactsDir, { recursive: true });
    // HETERO-BODY-TRIED-REASON: every try names why it ended (12-06 msb1: claude/agy «unavailable» with no reason in the receipt)
    const tried: { body: string; ended: string; why?: string }[] = [];
    // the fallback order is read only when the asked body cannot run (the live pace read is not free)
    const weights = deps.fallbackWeights ?? liveFallbackWeights;
    const order = function* (): Generator<string> { yield input.body; if (node.allow_fallback !== false) yield* nextBodies(policy, c, input.kind, input.body, weights()).slice(1); };
    for (const body of order()) {
      const door = c.doors[body]!;
      const row = policy.bodies[body];
      if (!row) { tried.push({ body, ended: 'unavailable', why: 'no row in copilot-goal.yaml bodies' }); continue; }
      if (row.bin && !installed(row.bin)) { tried.push({ body, ended: 'unavailable', why: tryReason(`${row.bin} is not on PATH`, c) }); continue; }
      // the body's output folder is part of its work (ELANOUS_ELAN_ARTIFACTS) — only the handoff tree itself is never re-collected
      const handoffTree = join(input.artifactsDir, c.handoff.dir.split('/')[0]!);
      const before = snapshot(input.workdir, policy, [handoffTree]);
      const snapshotDir = incoming ? mkdtempSync(join(tmpdir(), 'body-handoff-')) : null;
      let r: BodyDoorResult;
      try {
        let handoffRef: HandoffReference | null = null;
        if (incoming && snapshotDir) {
          const { verified } = incoming;
          const paths = handoffPaths(c, snapshotDir, verified.manifest.node);
          mkdirSync(paths.files, { recursive: true });
          for (const file of verified.manifest.files) {
            const dest = join(paths.files, file.path);
            mkdirSync(dirname(dest), { recursive: true });
            writeFileSync(dest, verified.readFile(file.path)!);
          }
          writeFileSync(paths.manifest, verified.readManifest());
          handoffRef = { artifactsDir: snapshotDir, manifestPath: paths.manifest, manifestSha256: incoming.ref.manifestSha256 };
        }
        const handoffIn = handoffRef?.manifestPath ?? null;
        const env = { ...(handoffIn ? { [c.handoff.envIn]: handoffIn } : {}), [c.handoff.envOut]: input.artifactsDir };
        r = await doors[door]({ body, door, goal, ...(testPath ? { focusedTest: testPath } : {}), workdir: input.workdir, artifactsDir: input.artifactsDir, env, handoffIn, handoffRef,
          verb: str(node.verb) ?? undefined, size: str(node.size) ?? undefined, timeoutMs: policy.timeoutMs, runId: ctx.runId, node: ctx.nodeId, ...(ctx.signal ? { signal: ctx.signal } : {}) });
      } finally {
        if (snapshotDir) rmSync(snapshotDir, { recursive: true, force: true });
      }
      const ended = r.ended !== 'error' ? r.ended : probeReasonOf(c, r.text)?.class === 'rate-limit' ? 'rate-limit' : r.signedOut === true ? 'unavailable' : r.ended;
      tried.push(ended === 'ok' ? { body, ended } : { body, ended, why: tryReason(r.text, c) });
      if (!ctx.signal?.aborted && (ended === 'unavailable' || ended === 'rate-limit' || (ended === 'timeout' && node.allow_fallback !== false))) continue;
      const after = snapshot(input.workdir, policy, [handoffTree, ...(r.diagnostics ?? [])]);
      const decision = verdict || focusedTest ? r.text.trim() : null;
      if (ended === 'ok' && decision !== null) {
        if (decision !== 'PASS' && decision !== 'FAIL') {
          return { ok: false, outcome: 'failed', error: 'Expected an explicit PASS or FAIL verdict',
            evidence: { handler: 'body', tried } };
        }
        return { ok: true, outcome: decision,
          result: { body, verdict: decision, handoff: incoming?.ref.manifestPath ?? null },
          evidence: { handler: 'body', tried, verdict: decision } };
      }
      let artifacts = [...after].filter(([f, h]) => before.get(f) !== h).map(([f]) => f).sort();
      // HETERO-ENVELOPE-FALLBACK: the output contract outranks the goal's wording — a maker that wrote its deliverable but no envelope
      // (12-06 HQ agy: «Write only that file» taken literally) gets one per deliverable from the harness, marked envelope_by — a maker
      // that received a handoff and made new files too · a reader that only passes the handoff on wrote nothing (artifacts empty)
      const envelopesBy: string[] = [];
      if (ended === 'ok' && !r.handoff && artifacts.length && !artifacts.some((f) => !f.includes('/') && f.endsWith('.artifact.json'))) {
        // a deliverable an envelope already in the folder names (an earlier visit wrote it) is covered — no second envelope
        const covered = coveredTargets(input.workdir);
        for (const e of fallbackEnvelopes(c, artifacts.filter((f) => !covered.has(f)), { body, node: ctx.nodeId }, (name) => existsSync(join(input.workdir, name)))) {
          writeFileSync(join(input.workdir, e.file), `${JSON.stringify(e.envelope, null, 2)}\n`);
          envelopesBy.push(e.file);
        }
        artifacts = [...artifacts, ...envelopesBy].sort();
      }
      // output past the inline line is never truncated: it is written to a file and the receipt names that path
      const big = Buffer.byteLength(r.text) > policy.outputInlineMaxBytes;
      const outputPath = big ? join(input.artifactsDir, `${ctx.nodeId}.${body}.out.txt`) : null;
      if (outputPath) writeFileSync(outputPath, r.text);
      let handoff = r.handoff ?? null;
      const handoffLines: string[] = [];
      if (ended === 'ok' && !handoff && artifacts.length) {
        // a handoff is immutable once published: each visit of this node (a rework loop) publishes under its own id, earlier ones stay
        const visit = `${ctx.nodeId}-${randomUUID().slice(0, 8)}`;
        const h = writeHandoffManifest(c, { artifactsDir: input.artifactsDir, node: visit, body, sourceDir: input.workdir, files: artifacts });
        if (h.ok) handoff = { artifactsDir: input.artifactsDir, manifestPath: h.manifestPath, manifestSha256: h.manifestSha256 }; else handoffLines.push(...h.refusals);
      }
      // a body that «succeeded» but wrote nothing: a reader (verify · review) passes the verified handoff it received on unchanged ·
      // a maker with nothing to hand over leaves the next node nothing it may trust — a failure, never a silent done with no handoff
      if (ended === 'ok' && !handoff && handoffLines.length === 0) {
        if (!incoming) handoffLines.push('empty result: the body wrote no file to hand over');
        else {
          // the reader re-publishes the bytes it VERIFIED before its turn (held in memory) under its own visit id — what the next node
          // receives never depends on the source staying untouched while this body ran
          const held = mkdtempSync(join(tmpdir(), 'body-reader-'));
          try {
            const files = incoming.verified.manifest.files.map((f) => f.path);
            for (const f of files) { mkdirSync(dirname(join(held, f)), { recursive: true }); writeFileSync(join(held, f), incoming.verified.readFile(f)!); }
            const h = writeHandoffManifest(c, { artifactsDir: input.artifactsDir, node: `${ctx.nodeId}-${randomUUID().slice(0, 8)}`, body, sourceDir: held, files,
              ...(incoming.verified.manifest.partial ? { partial: true, reason: incoming.verified.manifest.reason } : {}) });
            if (h.ok) handoff = { artifactsDir: input.artifactsDir, manifestPath: h.manifestPath, manifestSha256: h.manifestSha256 }; else handoffLines.push(...h.refusals);
          } finally { rmSync(held, { recursive: true, force: true }); }
        }
      }
      const ok = ended === 'ok' && handoffLines.length === 0;
      return { ok: true, outcome: ok ? 'done' : 'failed',
        result: { ...(r.abortReason ? { abort_reason: r.abortReason } : {}), part: ctx.nodeId, body, door, ok, artifacts, handoff: handoff?.manifestPath ?? null, handoff_ref: handoff, runId: ctx.runId,
          ...(outputPath ? { output_path: outputPath } : { text: r.text }) },
        evidence: { handler: 'body', tried, ...(r.diagnostics ? { diagnostics: r.diagnostics } : {}), ...(envelopesBy.length ? { envelopes_by_handler: envelopesBy } : {}), ...(handoffLines.length ? { refusals: handoffLines } : {}), ...(input.handoffIn ? { handoff_in: input.handoffIn } : {}) } };
    }
    const lastCause = tried.at(-1)?.why;
    return { ok: false, outcome: 'failed', error: `no body could run the node: ${tried.map((t) => `${t.body} ${t.ended}`).join(' · ')}${lastCause ? `: ${lastCause}` : ''}`, evidence: { handler: 'body', tried } };
  };
}

// ---------- the live doors (each reuses the existing path — no second driver) ----------

const handoffBrief = (req: BodyDoorRequest): string => {
  const inn = Object.entries(req.env).map(([k, v]) => `${k}=${v}`).join(' ');
  // HETERO-ENVELOPE-FALLBACK: the output contract comes FIRST and says it holds even when the task asks for one file only
  return `Output contract (always applies, even when the task below says to write only one file): for each deliverable you write in the work folder, also write a top-level <id>.artifact.json envelope next to it. Use apiVersion "elanous/elan-artifact@1", id "<department>.<name>" (lowercase), kind (doc, sheet, image, 3d, video, page, audio or package), title, path relative to the work folder, producedBy with elan/template/role, version 1 and facts ({} if empty).

Mission reply files and temporary output paths are transport only. Never create artifact envelopes for them.

Task:
${req.goal}

Work in this folder: ${req.workdir}. Inputs from the previous step and your output folder: ${inn}`;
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
    via: req.door === 'native' ? 'native' : 'structured', workdir: req.workdir, brief: handoffBrief(req), env: req.env, attempt: 1, session: null,
    timeoutMs: req.timeoutMs, ...(req.signal ? { signal: req.signal } : {}) }, () => {});
  const ended = r.ended === 'asks' ? 'error' : r.ended;
  // a mission body (codex · claude · agy) that ran no tool turn failed at its own start — its sign-in, never the target's answer
  return { ended, text: r.text, signedOut: req.door === 'mission' && bodySignedOut({ ended, text: r.text, workTurns: r.turns }) };
};

/** acp (claude-acp) = the ACP implementer (Claude subscription adapter) in the node's folder. */
const acpDoor: BodyDoor = async (req) => {
  const { makeAcpImplementer } = await import('../agent-substrate/acp-implementer.js');
  try {
    const r = await makeAcpImplementer({ worktree: req.workdir, env: { ...process.env, ...req.env }, timeoutMs: req.timeoutMs })(handoffBrief(req));
    return { ended: 'ok', text: r.text };
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    // a thrown ACP error is the adapter's own (handshake · protocol) — the agent's task output arrives as its reply, never here
    // its start-failure class (contract probe_reasons: not-installed · not-logged-in · handshake-mismatch · env-missing) → next body
    return { ended: 'error', text: m, signedOut: bodySignedOut({ ended: 'error', text: m, workTurns: 0 }) };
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
    ref = (await driver.spawn({ goal: req.focusedTest ?? req.goal, owner: `graph:${req.runId}`, params: { repo: req.workdir, workdir, deliverable: 'document',
      ...(req.focusedTest ? { completion: 'focused-test' } : {}),
      ...(req.handoffIn ? { handoffIn: req.handoffIn, handoffRef: req.handoffRef } : {}) } }, policy, () => {})).ref;
  } catch (e) { return { ended: 'error', text: e instanceof Error ? e.message : String(e) }; }
  await driver.cleanup!(ref, policy);
  const end = driver.end(ref);
  if (req.focusedTest && end?.state === 'done') return { ended: 'ok', text: 'PASS' };
  return { ended: end?.state === 'done' ? 'ok' : 'error', text: end?.reply ?? 'no end', handoff: driver.handoff(ref) };
};

/** HETERO-BODY-DOOR-GROK-SUBAGENT — the mission door under the usage-cap policy: a body whose own quota reads `exhausted`
 *  (grok: llm/accounts.yaml grok.weekly_cap_percent via readCachedGrokQuota) is not opened — `rate-limit` → the next body by fit.
 *  `unknown` passes (an unreadable quota is never folded into «exhausted» — the same rule as every grok reader). */
export function capGuardedMissionDoor(door: BodyDoor, quota: (body: string) => 'usable' | 'exhausted' | 'unknown'): BodyDoor {
  return async (req) => quota(req.body) === 'exhausted'
    ? { ended: 'rate-limit', text: `${req.body} usage cap reached (llm/accounts.yaml ${req.body}.weekly_cap_percent) — not opened` }
    : door(req);
}

const liveQuota = (body: string): 'usable' | 'exhausted' | 'unknown' => {
  if (body !== 'grok') return 'unknown';
  try { return (require('../oauth/codex-account-store.js') as typeof import('../oauth/codex-account-store.js')).readCachedGrokQuota(); }
  catch { return 'unknown'; }
};

/** subagent = an Agent inside this eln process — the same dispatchAgent the graph's map-reduce runs local shards with. It works in the
 *  node's folder (the brief names it) and writes its files and envelopes under ELANOUS_ELAN_ARTIFACTS like every body. */
type AgentDispatch = (args: Record<string, unknown>, opts: import('../skills/tools/agent.js').DispatchAgentOpts) => Promise<{ output: unknown }>;

/** Only graph workers participate in the hand draw. Keep the inherited brain on other draws or a missing login. */
export function graphSubagentDoor(dispatch: AgentDispatch, grok: import('../llm/types.js').LLMProvider,
  weights: Readonly<Record<string, number>>, payerCurve: (payer: string) => number, clock?: TimeoutClock): BodyDoor {
  return async req => {
    const controller = new AbortController();
    const parentAbort = () => controller.abort(req.signal?.reason);
    if (req.signal?.aborted) parentAbort();
    else req.signal?.addEventListener('abort', parentAbort, { once: true });
    let monitor: ReturnType<typeof watchSubagentTimeout> | undefined;
    let reason: SubagentTimeoutReason | undefined;
    let removeAbort = () => {};
    const diagnostics = [join(req.artifactsDir, `watchdog-${randomUUID()}`)];
    try {
      controller.signal.throwIfAborted();
      const profile = subagentTimeoutBudget(req.verb ?? (req.focusedTest ? 'verify' : undefined), req.size);
      const budget = req.verb || req.size || req.focusedTest ? profile : { ...profile, wallMs: Math.min(profile.wallMs, req.timeoutMs) };
      const stopped = new Promise<never>((_, reject) => {
        const onAbort = () => reject(controller.signal.reason);
        controller.signal.addEventListener('abort', onAbort, { once: true });
        removeAbort = () => controller.signal.removeEventListener('abort', onAbort);
      });
      // Attach immediately: cancellation can arrive during dynamic imports below.
      void stopped.catch(() => {});
      monitor = watchSubagentTimeout(budget, req.workdir, r => {
        reason = r;
        debug.log('agent.timeout', 'aborted', { ...r, runId: req.runId, node: req.node }, { level: 'warn' });
        controller.abort(r);
      }, clock);
      const { weightedPick } = await import('../kit/resource-facts/llm-mix.js');
      const picked = weightedPick(weights, Object.keys(weights), `${req.runId}:${req.node}`);
      const useGrok = picked === 'grok' && payerCurve('grok') > 0 && grok.available();
      // Verification keeps its immutable-handoff capability; ordinary work inherits
      // the CLI coding catalog, bound to this node's assigned worktree (never process.cwd()).
      const { buildBodyToolCatalog, prepareBodyTools } = await import('../cli/body-tool-catalog.js');
      const { getUserConfig } = await import('../user-config.js');
      // The verifier can only run the
      // fixed focused-test graph on the immutable handoff, never a supplied shell command.
      const focused = req.focusedTest && req.handoffRef;
      if (!focused) await prepareBodyTools();
      let execution: Promise<string> | undefined;
      const verify = async () => {
        const { runGraph } = await import('./runner.js');
        const root = mkdtempSync(join(tmpdir(), 'body-focused-'));
        try {
          const workdir = join(root, 'work');
          mkdirSync(workdir);
          const result = await runGraph(join(import.meta.dir, '../../graphs/work/focused-test.yaml'), {
            quiet: true, input: { ask: req.focusedTest, context: { workdir, artifacts: req.artifactsDir, handoff_ref: req.handoffRef } },
            deps: { root }, signal: controller.signal,
          });
          return result.status === 'done' ? 'PASS' : 'FAIL';
        } finally { rmSync(root, { recursive: true, force: true }); }
      };
      controller.signal.throwIfAborted();
      // SUBAGENT-TIMEOUT-POLICY-LONGRUN: the policy budget (not part_timeout_ms) bounds the supervised child.
      const supervised: AgentDispatch = focused ? dispatch : (args, opts) => superviseSubagent(dispatch, args, { ...opts,
        signal: AbortSignal.any([...(opts.signal ? [opts.signal] : []), AbortSignal.timeout(budget.wallMs)]) },
        diagnostics[0]!);
      let refused: string | undefined;
      const r = await Promise.race([stopped, supervised({ description: `${req.node} (${req.runId})`, prompt: handoffBrief(req), run_in_background: false,
        isolation: 'cwd' },
        { awaitResult: true, cwd: req.workdir, onChildProgress: () => monitor?.progress(),
          ...(req.verbTools ? {
            exactToolCatalog: true,
            onChildToolCall: ({ name }: { name: string }) => {
              if (!req.verbTools!.specs.some(t => t.name === name))
                refused = 'Undeclared verb tool refused: ' + name.replace(/[\r\n]/g, ' ');
            },
            inheritGeneralPurposeToolCatalog: true,
            buildChildToolCatalog: (cwd: string) => ({
              workingDirectory: cwd, specs: req.verbTools!.specs,
              dispatch: async (name: string, args: Record<string, unknown>) => {
                if (!req.verbTools!.specs.some(t => t.name === name)) {
                  refused = 'Undeclared verb tool refused: ' + name.replace(/[\r\n]/g, ' ');
                  throw new Error(refused);
                }
                return req.verbTools!.dispatch(name, args);
              },
            }),
          } : focused ? {
            hostTools: [{ name: 'Bash', description: 'Run only the requested bun test on the handoff',
              parameters: { type: 'object', properties: { command: { type: 'string', enum: [`bun test ./${req.focusedTest}`] } }, required: ['command'] } }],
            dispatchTool: async (name: string, args: Record<string, unknown>) => {
              if (name !== 'Bash' || args.command !== `bun test ./${req.focusedTest}`) throw new Error('Only the focused test is allowed');
              return execution ??= verify();
            },
          } : {
            inheritGeneralPurposeToolCatalog: true,
            buildChildToolCatalog: (cwd: string) => buildBodyToolCatalog(getUserConfig(), cwd, { signal: req.signal }),
          }),
          ...(useGrok ? { provider: grok } : {}), signal: controller.signal })]);
      controller.signal.throwIfAborted();
      if (refused) return { ended: 'error', text: refused, diagnostics };
      if (focused && (!execution || await execution !== String(r.output).trim())) {
        return { ended: 'error', text: 'The verification reply lacks a matching focused test result', diagnostics };
      }
      return { ended: 'ok', text: String(r.output ?? ''), diagnostics };
    } catch (e) {
      if (reason) return { ended: 'timeout', text: `Subagent ${reason.clock} timeout; workspace retained for resume`, abortReason: reason, diagnostics };
      return { ended: 'error', text: e instanceof Error ? e.message : String(e), diagnostics };
    } finally {
      monitor?.dispose();
      removeAbort();
      req.signal?.removeEventListener('abort', parentAbort);
    }
  };
}

const subagentDoor: BodyDoor = async req => {
  const { dispatchAgent } = await import('../skills/tools/agent.js');
  const { GrokProvider } = await import('../llm.js');
  const { liveMixWeights, livePayerCurve } = await import('../kit/resource-facts/llm-mix.js');
  const { testFakeLlmDefaultSelected } = await import('../ux-sim/fake-llm.js');
  const weights = testFakeLlmDefaultSelected() ? {} : liveMixWeights('hand-medium') ?? {};
  return graphSubagentDoor(dispatchAgent, GrokProvider, weights, livePayerCurve)(req);
};

export const liveDoors: Record<HeteroDoor, BodyDoor> = { mission: capGuardedMissionDoor(copilotDoor, liveQuota), native: copilotDoor, acp: acpDoor,
  'fleet-child-harness': fleetDoor, subagent: subagentDoor };

export const bodyHandler: InProcessHandler = createBodyHandler();
