// SIM-WORLD worker · HETERO-M2-BODY-HANDLER — one `handler:body` for every body (hetero-body@1 doors · copilot-goal.yaml bodies).
//   L1 BODY-PARITY: the same plain-folder goal through each door (mission · acp · fleet-child-harness · native) → the same receipt
//      shape (the contract's receipt.fields) and a handoff@1 the next body receives ready.
//   L2 (event injection): a body not installed → the next body by copilot fit · a rate-limited body → the next body · a handed-over file
//      changed → refused before any body runs · a reply past the policy's inline line → written to a file, the receipt names its path.
// Faked boundary only: the doors' processes (each fake writes a file into the node's folder). The handler, the registry, the contract,
// the body rows and the inline line come from the shipped files.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBodyHandler, loadBodyHandlerPolicy, type BodyDoor, type BodyHandlerPolicy } from '../../../graph-runner/body-handler.js';
import { defaultProductionInProcessHandlers, type InProcessHandlerResult } from '../../../graph-runner/in-process-registry.js';
import { loadHeteroBodyContract, verifyHandoffManifest, type HeteroDoor } from '../../../kit/hetero-body/contract.js';
import type { SimWorldScenario } from '../types.js';

type R = { ok: boolean; reason?: string; observed: Record<string, unknown> };
const c = loadHeteroBodyContract();

function fakeDoors(calls: string[], over: Partial<Record<string, Awaited<ReturnType<BodyDoor>>>> = {}): Record<HeteroDoor, BodyDoor> {
  const door: BodyDoor = async (req) => {
    calls.push(req.body);
    const forced = over[req.body];
    if (forced) return forced;
    writeFileSync(join(req.workdir, `${req.body}.md`), `# made by ${req.body}\n`);
    return { ended: 'ok', text: `wrote ${req.body}.md` };
  };
  return { mission: door, acp: door, 'fleet-child-harness': door, native: door };
}

async function run(body: string, opts: { calls?: string[]; over?: Partial<Record<string, Awaited<ReturnType<BodyDoor>>>>; installed?: (b: string) => boolean;
  policy?: BodyHandlerPolicy; handoffIn?: string; dir?: string } = {}) {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), `body-parity-${body}-`));
  const workdir = join(dir, 'work'); mkdirSync(workdir, { recursive: true });
  const calls = opts.calls ?? [];
  const handler = createBodyHandler({ doors: fakeDoors(calls, opts.over), installed: opts.installed ?? (() => true), ...(opts.policy ? { policy: () => opts.policy! } : {}) });
  const r = await handler({ graphId: `sim-${body}`, runId: `sim-${body}`, nodeId: `make-${body}`, input: { body, ask: 'Write a one-page brief', kind: 'doc',
    context: { workdir, ...(opts.handoffIn ? { handoff_in: opts.handoffIn } : {}) } }, outputs: {} }) as InProcessHandlerResult;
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
      const v = typeof res.handoff === 'string' ? verifyHandoffManifest(c, res.handoff) : null;
      if (!v?.ok || v.outcome !== 'ready') problems.push(`${b}: handoff not ready`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  const full = c.receiptFields.join(',');
  const observed = { registered, bodies, doors: [...doorsSeen].sort(), shapes, problems };
  if (!registered) return { ok: false, reason: 'handler:body is not registered in the production registry', observed };
  if (!bodies.includes('claude-acp') || !bodies.includes('child-harness')) return { ok: false, reason: 'the body list lacks claude-acp / child-harness rows', observed };
  if (doorsSeen.size !== 4) return { ok: false, reason: `not every door ran: ${[...doorsSeen].join(' ')}`, observed };
  if (Object.values(shapes).some((s) => s !== full)) return { ok: false, reason: 'the receipt shape differs between bodies', observed };
  if (problems.length) return { ok: false, reason: problems.join('; '), observed };
  return { ok: true, observed };
}

export async function bodyFallback(): Promise<R> {
  const policy = loadBodyHandlerPolicy();
  // not installed: codex's bin is missing → the next body by fit for doc
  const a = await run('codex', { installed: (bin) => bin !== policy.bodies.codex!.bin });
  // rate limited: claude's door answers a rate limit → the next body
  const b = await run('claude', { over: { claude: { ended: 'error', text: 'Error: rate limit reached (429)' } } });
  const ar = a.r.result as Record<string, unknown>; const br = b.r.result as Record<string, unknown>;
  const observed = { notInstalled: { outcome: a.r.outcome, body: ar?.body, tried: a.r.evidence?.tried }, rateLimited: { outcome: b.r.outcome, body: br?.body, tried: b.r.evidence?.tried } };
  for (const d of [a.dir, b.dir]) rmSync(d, { recursive: true, force: true });
  if (a.r.outcome !== 'done' || ar?.body === 'codex') return { ok: false, reason: 'a missing body did not hand the node to the next body', observed };
  const docFit = (x: string) => policy.bodies[x]?.fit.doc ?? 0;
  const best = Object.keys(policy.bodies).filter((x) => x !== 'codex' && c.doors[x]).sort((p, q) => docFit(q) - docFit(p))[0];
  if (ar?.body !== best) return { ok: false, reason: `the next body was not the best fit (${best})`, observed };
  if (b.r.outcome !== 'done' || br?.body === 'claude') return { ok: false, reason: 'a rate-limited body did not hand the node on', observed };
  return { ok: true, observed };
}

export async function bodyHandoffChanged(): Promise<R> {
  const made = await run('codex');
  try {
    const manifest = String((made.r.result as Record<string, unknown>).handoff);
    appendFileSync(join(manifest, '..', 'files', 'codex.md'), 'edited after handover\n');
    const calls: string[] = [];
    const next = await run('claude', { calls, dir: made.dir });
    const again = await run('claude', { calls, handoffIn: manifest, dir: mkdtempSync(join(tmpdir(), 'body-parity-recv-')) });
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
  scene('BODY-HANDOFF-CHANGED', 'A handed-over file changed after the maker finished is refused before any body runs', bodyHandoffChanged),
  scene('BODY-OUTPUT-LINE', 'A reply past the inline line is written to a file and the receipt names its path', bodyOutputLine),
];
