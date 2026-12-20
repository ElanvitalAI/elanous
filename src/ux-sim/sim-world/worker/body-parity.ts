// SIM-WORLD worker · HETERO-M2-BODY-HANDLER — one `handler:body` for every body (hetero-body@1 doors · copilot-goal.yaml bodies).
//   L1 BODY-PARITY: the same plain-folder goal through each door (mission · acp · fleet-child-harness · native) → the same receipt
//      shape (the contract's receipt.fields) and a handoff@1 the next body receives ready.
//   L2 (event injection): a body not installed → the next body by copilot fit · a rate-limited body → the next body · a handed-over file
//      changed → refused before any body runs · a reply past the policy's inline line → written to a file, the receipt names its path.
//   L2 BODY-PROBE-WHY (HETERO-BODY-PROBE-WHY · 12-06 msb1 H-2): a body that dies at its start — not-installed · not-logged-in ·
//      handshake-mismatch · env-missing (contract probe_reasons) — is named in tried[].why and hands the node on; the next body comes
//      from mix.yaml body_fallback (codex first · 대표 12-06 13:2x) × the payer's pace (a capped codex window drops codex behind).
//   L2 BODY-ENVELOPE-FALLBACK (HETERO-ENVELOPE-FALLBACK · 12-06 HQ agy launch-6795f5c3): the maker obeys «Write only that file» and
//      writes no envelope → the harness writes one per deliverable (envelope_by) and the handoff is ready for the next body.
//   L2 BODY-SHARED-FOLDER (내부 문서): a second maker in the folder an earlier maker used hands over only its own
//      files — the earlier envelope (its target not in this handoff) stays out instead of refusing the handoff.
//   The fallback weights in every scene = the shipped mix.yaml row at pace factor 1 (the live pace is not part of the world).
// Faked boundary only: the doors' processes (each fake writes a file into the node's folder). The handler, the registry, the contract,
// the body rows and the inline line come from the shipped files.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bodySignedOut, createBodyHandler, loadBodyHandlerPolicy, mixBodyFallback, nextBodies, parseBodyFallback, type BodyDoor, type BodyHandlerPolicy } from '../../../graph-runner/body-handler.js';
import { defaultProductionInProcessHandlers, type InProcessHandlerResult } from '../../../graph-runner/in-process-registry.js';
import { loadHeteroBodyContract, parseHandoffReference, verifyHandoffManifest, type HandoffReference, type HeteroDoor } from '../../../kit/hetero-body/contract.js';
import type { SimWorldScenario } from '../types.js';

type R = { ok: boolean; reason?: string; observed: Record<string, unknown> };
const c = loadHeteroBodyContract();

function fakeDoors(calls: string[], over: Partial<Record<string, Awaited<ReturnType<BodyDoor>>>> = {}): Record<HeteroDoor, BodyDoor> {
  const door: BodyDoor = async (req) => {
    calls.push(req.body);
    const forced = over[req.body];
    if (forced) return forced;
    writeFileSync(join(req.workdir, `${req.body}.md`), `# made by ${req.body}\n`);
    writeFileSync(join(req.workdir, 'body.doc.artifact.json'), JSON.stringify({
      apiVersion: 'elanous/elan-artifact@1', id: 'body.doc', kind: 'doc', title: req.body, path: `${req.body}.md`,
      producedBy: { elan: 'sim', template: 'body-parity', role: 'writer' }, version: 1, facts: {},
    }));
    return { ended: 'ok', text: `wrote ${req.body}.md` };
  };
  return { mission: door, acp: door, 'fleet-child-harness': door, native: door, subagent: door };
}

async function run(body: string, opts: { calls?: string[]; over?: Partial<Record<string, Awaited<ReturnType<BodyDoor>>>>; installed?: (b: string) => boolean;
  policy?: BodyHandlerPolicy; handoffIn?: HandoffReference; makerOutput?: InProcessHandlerResult; runId?: string; dir?: string;
  weights?: () => Readonly<Record<string, number>> | null; door?: BodyDoor } = {}) {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), `body-parity-${body}-`));
  const workdir = join(dir, 'work'); mkdirSync(workdir, { recursive: true });
  const calls = opts.calls ?? [];
  const doors = opts.door ? { mission: opts.door, acp: opts.door, 'fleet-child-harness': opts.door, native: opts.door, subagent: opts.door } : fakeDoors(calls, opts.over);
  const handler = createBodyHandler({ doors, installed: opts.installed ?? (() => true), fallbackWeights: opts.weights ?? (() => mixBodyFallback({})),
    ...(opts.policy ? { policy: () => opts.policy! } : {}) });
  const r = await handler({ graphId: `sim-${body}`, runId: opts.runId ?? `sim-${body}`, nodeId: `make-${body}`, input: { body, ask: 'Write a one-page brief', kind: 'doc',
    context: { workdir, ...(opts.handoffIn ? { handoff_in: opts.handoffIn.manifestPath, handoff_ref: opts.handoffIn } : {}) } }, outputs: opts.makerOutput ? { maker: opts.makerOutput } : {} }) as InProcessHandlerResult;
  return { r, dir, workdir, calls };
}

export async function bodyParity(): Promise<R> {
  const registered = typeof defaultProductionInProcessHandlers().body === 'function';
  const policy = loadBodyHandlerPolicy();
  const bodies = Object.keys(policy.bodies).filter((b) => c.doors[b]);
  const doorsSeen = new Set<string>();
  const shapes: Record<string, string> = {};
  const problems: string[] = [];
  for (const b of bodies) {
    const { r, dir } = await run(b);
    try {
      const res = (r.result ?? {}) as Record<string, unknown>;
      doorsSeen.add(String(res.door));
      shapes[b] = c.receiptFields.filter((f) => f in res).join(',');
      if (r.outcome !== 'done' || res.body !== b) problems.push(`${b}: ${r.outcome} ${r.error ?? ''}`);
      const ref = parseHandoffReference(res.handoff_ref);
      const v = ref ? verifyHandoffManifest(c, ref.artifactsDir, ref.manifestPath, ref.manifestSha256) : null;
      if (!v?.ok || v.outcome !== 'ready') problems.push(`${b}: handoff not ready`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  const full = c.receiptFields.join(',');
  const observed = { registered, bodies, doors: [...doorsSeen].sort(), shapes, problems };
  if (!registered) return { ok: false, reason: 'handler:body is not registered in the production registry', observed };
  if (!bodies.includes('claude-acp') || !bodies.includes('child-harness')) return { ok: false, reason: 'the body list lacks claude-acp / child-harness rows', observed };
  // HETERO-BODY-DOOR-GROK-SUBAGENT: five doors (mission · acp · fleet-child-harness · native · subagent)
  if (doorsSeen.size !== 5) return { ok: false, reason: `not every door ran: ${[...doorsSeen].join(' ')}`, observed };
  if (Object.values(shapes).some((s) => s !== full)) return { ok: false, reason: 'the receipt shape differs between bodies', observed };
  if (problems.length) return { ok: false, reason: problems.join('; '), observed };
  return { ok: true, observed };
}

export async function bodyFallback(): Promise<R> {
  const policy = loadBodyHandlerPolicy();
  // not installed: codex's bin is missing → the next body by mix.yaml body_fallback weight, then fit for doc
  const a = await run('codex', { installed: (bin) => bin !== policy.bodies.codex!.bin });
  // rate limited: claude's door answers a rate limit → the next body
  const b = await run('claude', { over: { claude: { ended: 'error', text: 'Error: rate limit reached (429)' } } });
  const ar = a.r.result as Record<string, unknown>; const br = b.r.result as Record<string, unknown>;
  const observed = { notInstalled: { outcome: a.r.outcome, body: ar?.body, tried: a.r.evidence?.tried }, rateLimited: { outcome: b.r.outcome, body: br?.body, tried: b.r.evidence?.tried } };
  for (const d of [a.dir, b.dir]) rmSync(d, { recursive: true, force: true });
  if (a.r.outcome !== 'done' || ar?.body === 'codex') return { ok: false, reason: 'a missing body did not hand the node to the next body', observed };
  const best = nextBodies(policy, c, 'doc', 'codex', mixBodyFallback({}))[1];
  if (ar?.body !== best) return { ok: false, reason: `the next body was not the first fallback (${best})`, observed };
  if (b.r.outcome !== 'done' || br?.body === 'claude') return { ok: false, reason: 'a rate-limited body did not hand the node on', observed };
  return { ok: true, observed };
}

export async function bodyHandoffChanged(): Promise<R> {
  const made = await run('codex');
  try {
    const ref = parseHandoffReference((made.r.result as Record<string, unknown>).handoff_ref);
    if (!ref) return { ok: false, reason: 'publisher did not return handoff metadata', observed: { outcome: made.r.outcome } };
    appendFileSync(join(ref.manifestPath, '..', 'files', 'codex.md'), 'edited after handover\n');
    const calls: string[] = [];
    const next = await run('claude', { calls, dir: made.dir });
    const again = await run('claude', { calls, handoffIn: ref, makerOutput: made.r, runId: 'sim-codex', dir: mkdtempSync(join(tmpdir(), 'body-parity-recv-')) });
    rmSync(again.dir, { recursive: true, force: true });
    const observed = { outcome: again.r.outcome, error: again.r.error, calls, nextOk: next.r.outcome };
    if (again.r.outcome !== 'failed' || !String(again.r.error).includes('changed')) return { ok: false, reason: 'a changed handoff was not refused', observed };
    if (calls.length !== 1) return { ok: false, reason: 'a body ran on a changed handoff', observed };
    return { ok: true, observed };
  } finally { rmSync(made.dir, { recursive: true, force: true }); }
}

export async function bodyOutputLine(): Promise<R> {
  const shipped = loadBodyHandlerPolicy();
  // the line is the shipped one; the event is a reply one byte past it
  const big = 'x'.repeat(shipped.outputInlineMaxBytes + 1);
  const { r, dir } = await run('agy', { over: { agy: { ended: 'ok', text: big } } });
  try {
    const res = r.result as Record<string, unknown>;
    const path = typeof res.output_path === 'string' ? res.output_path : null;
    const observed = { outcome: r.outcome, path, inline: 'text' in res, bytes: path && existsSync(path) ? readFileSync(path).length : null };
    if (!path || observed.inline || observed.bytes !== big.length) return { ok: false, reason: 'a reply past the line was not written to a file', observed };
    return { ok: true, observed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function bodyProbeWhy(): Promise<R> {
  const policy = loadBodyHandlerPolicy();
  // the four start-failure events as each body's CLI writes them (12-06 msb1 ledger lines for the sign-in ones)
  const events: [string, string, string][] = [
    ['claude', 'not-logged-in', 'Error: agent exited with code 1: Your Claude session has expired. Sign in again to continue (claude auth login).'],
    ['agy', 'not-logged-in', 'Error: agent exited with code 1: agy acp auth: Authentication required'],
    ['claude-acp', 'not-installed', 'spawn claude-agent-acp ENOENT'],
    ['claude-acp', 'handshake-mismatch', 'ACP initialize: Method not found (-32601)'],
    ['claude', 'env-missing', 'CLAUDE_CONFIG_DIR is not set'],
  ];
  const seen: Record<string, unknown>[] = [];
  const problems: string[] = [];
  for (const [body, cls, text] of events) {
    const { r, dir } = await run(body, { over: { [body]: { ended: 'error', text, signedOut: bodySignedOut({ ended: 'error', text, workTurns: 0 }) } } });
    rmSync(dir, { recursive: true, force: true });
    const tried = (r.evidence?.tried ?? []) as { body: string; ended: string; why?: string }[];
    const next = (r.result as Record<string, unknown> | undefined)?.body;
    const want = nextBodies(policy, c, 'doc', body, mixBodyFallback({}))[1];
    seen.push({ body, cls, outcome: r.outcome, first: tried[0], next });
    if (r.outcome !== 'done' || tried[0]?.ended !== 'unavailable' || !tried[0]?.why?.startsWith(`${cls}: `)) problems.push(`${body}/${cls}: ${JSON.stringify(tried[0])}`);
    if (next !== want) problems.push(`${body}/${cls}: next ${String(next)} ≠ ${want}`);
  }
  // codex first after a signed-out claude · a capped codex window (pace factor 0) drops codex behind the weighted bodies
  const shippedOrder = nextBodies(policy, c, 'doc', 'claude', mixBodyFallback({}));
  const cappedOrder = nextBodies(policy, c, 'doc', 'claude', mixBodyFallback({ 'openai-codex': 0 }));
  const noRow = parseBodyFallback({ version: 1 }, {});
  const observed = { seen, shippedOrder, cappedOrder, noRow, problems };
  if (problems.length) return { ok: false, reason: problems.join('; '), observed };
  if (shippedOrder[1] !== 'codex') return { ok: false, reason: 'codex is not the first fallback in the shipped mix row', observed };
  if (cappedOrder[1] === 'codex') return { ok: false, reason: 'a capped codex window still leads the fallback', observed };
  if (noRow !== null) return { ok: false, reason: 'no body_fallback row did not fall back to the fit order', observed };
  return { ok: true, observed };
}

export async function bodyEnvelopeFallback(): Promise<R> {
  // the agy reproduction: the door writes the one file the goal named and nothing else (no envelope)
  const literal: BodyDoor = async (req) => { writeFileSync(join(req.workdir, 'brief.md'), '# brief\n'); return { ended: 'ok', text: 'Wrote brief.md only, as asked.' }; };
  const { r, dir, workdir } = await run('agy', { door: literal });
  try {
    const res = (r.result ?? {}) as Record<string, unknown>;
    const ref = parseHandoffReference(res.handoff_ref);
    const v = ref ? verifyHandoffManifest(c, ref.artifactsDir, ref.manifestPath, ref.manifestSha256) : null;
    const observed = { outcome: r.outcome, body: res.body, envelopes: r.evidence?.envelopes_by_handler, artifacts: res.artifacts, handoff: v?.ok ? v.outcome : v?.refusals };
    if (r.outcome !== 'done' || res.body !== 'agy') return { ok: false, reason: 'a maker without an envelope did not finish the node', observed };
    if (!v?.ok || v.outcome !== 'ready') return { ok: false, reason: 'the handoff is not ready for the next body', observed };
    const files = (r.evidence?.envelopes_by_handler ?? []) as string[];
    const env = files[0] ? JSON.parse(readFileSync(join(workdir, files[0]), 'utf8')) as { path?: string; facts?: Record<string, unknown> } : null;
    if (files.length !== 1 || env?.path !== 'brief.md' || env.facts?.envelope_by !== c.envelopeFallback.by) return { ok: false, reason: 'the harness envelope does not name the deliverable', observed };
    return { ok: true, observed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function bodySharedFolder(): Promise<R> {
  const first = await run('codex');
  try {
    const literal: BodyDoor = async (req) => { writeFileSync(join(req.workdir, 'summary.md'), '# summary\n'); return { ended: 'ok', text: 'wrote summary.md' }; };
    const second = await run('agy', { door: literal, dir: first.dir });
    const ref = parseHandoffReference((second.r.result as Record<string, unknown> | undefined)?.handoff_ref);
    const v = ref ? verifyHandoffManifest(c, ref.artifactsDir, ref.manifestPath, ref.manifestSha256) : null;
    const observed = { first: first.r.outcome, second: second.r.outcome, refusals: second.r.evidence?.refusals, envelopes: v?.ok ? v.manifest.envelopes : null };
    if (first.r.outcome !== 'done') return { ok: false, reason: 'the first maker did not finish', observed };
    if (second.r.outcome !== 'done' || !v?.ok || v.outcome !== 'ready') return { ok: false, reason: 'the second maker in the shared folder could not hand over', observed };
    if (v.manifest.envelopes.length !== 1 || v.manifest.envelopes[0] === 'body.doc') return { ok: false, reason: 'the earlier maker\'s envelope rode along in the second handoff', observed };
    return { ok: true, observed };
  } finally { rmSync(first.dir, { recursive: true, force: true }); }
}

const scene = (id: string, title: string, fn: () => Promise<R>): SimWorldScenario => ({
  id, title,
  async run(ctx) {
    const r = await fn();
    ctx.recorder.event(`${id.toLowerCase()}.end`, r.observed);
    return r.ok ? { ok: true } : { ok: false, reason: r.reason!, diff: JSON.stringify(r.observed).slice(0, 2000) };
  },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('BODY-PARITY', 'Every body runs the same node through its door and returns the same receipt with a ready handoff', bodyParity),
  scene('BODY-FALLBACK', 'A body that is not installed or is rate-limited hands the node to the next body by fit', bodyFallback),
  scene('BODY-PROBE-WHY', 'A body that dies at its start names why (not-installed · not-logged-in · handshake-mismatch · env-missing) and hands the node to the mix.yaml fallback (codex first)', bodyProbeWhy),
  scene('BODY-ENVELOPE-FALLBACK', 'A maker that wrote its deliverable but no envelope gets one from the harness and the handoff is ready', bodyEnvelopeFallback),
  scene('BODY-SHARED-FOLDER', 'A second maker in a folder an earlier maker used hands over only its own files', bodySharedFolder),
  scene('BODY-HANDOFF-CHANGED', 'A handed-over file changed after the maker finished is refused before any body runs', bodyHandoffChanged),
  scene('BODY-OUTPUT-LINE', 'A reply past the inline line is written to a file and the receipt names its path', bodyOutputLine),
];
