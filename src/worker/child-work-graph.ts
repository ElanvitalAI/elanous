// HETERO-M1-WORKGRAPH-RUNTIME — a non-code child-harness body walks its completion's work graph (hetero-body@1 · graphs/contracts/hetero-body.yaml).
// S: since ELAN-DOCUMENT-BODY a document/data/media body was ONE `eln agent --json '{goal}'` turn in a plain folder — no graph, no
//    node kinds, no handoff to the next body, and a timed-out body left nothing a verifier could trust.
// C: the contract (#42889) decided the three answers — work graph = graphs/work/<completion>.yaml · handoff = elanous/handoff@1
//    (sha256 per file) under the body's artifacts dir · salvage = a partial handoff before cleanup for a timeout/budget stop only.
// Q: what does the child-harness driver need to run that without a second path?
// A: this module — pick the work graph (contract path, else the completion's DEFAULT_HANDS composition) · fill the runtime argv
//    (`{work_graph}` · `{work_input}` = the graph-run envelope {ask, context, prior}) · read the `eln graph run --json` end ·
//    write the body's handoff (full on done · partial on a salvage stop · none on a supervisor stop).
// 세 얼굴: 관측 = the end line names `work-graph <file>` and `handoff <manifest>` / 판단 근거 = the work graph's terminal_status ⊕
//          the contract's salvage prefixes / 수복과 인계 = the manifest is the next body's ELANOUS_HANDOFF_IN.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { readGraphFile } from '../graph-v2/graph-document.js';
import {
  salvageWritesHandoff, verifyHandoffManifest, workGraphFor, writeHandoffManifest, type HeteroBodyContract, type HandoffReference,
} from '../kit/hetero-body/contract.js';
import type { GraphRunEnd } from './child-harness-graph.js';
import { verbProvenance } from '../graph-runner/verb-provenance.js';
import { checkVerbPayload, shippedVerbCatalog, standaloneVerbUnit } from '../graph-runner/verb-catalog.js';
import { lastJsonObject } from '../graph-runner/runner-primitives.js';

/** The body name the child-harness door has in the contract's doors (graphs/contracts/hetero-body.yaml). */
export const CHILD_HARNESS_BODY = 'child-harness';

/** CHILD-HARNESS-VERB-UNITS: one standalone verb unit (verb-catalog standaloneVerbUnit) — its file and the envelope inputs it reads. */
export interface VerbUnitPick { readonly verb: string; readonly path: string; readonly inputs: readonly string[] }

export type WorkGraphPick =
  | { readonly ok: true; readonly completion: string; readonly path: string; readonly fellBackFrom: string | null; readonly verb?: VerbUnitPick }
  | { readonly ok: false; readonly refused: string };

/**
 * Which work graph this body walks: `params.completion` wins over the deliverable kind (contract `workGraphFor`). A missing
 * graphs/work/<completion>.yaml falls back to that completion's DEFAULT_HANDS composition (task-hand · the same fallback a card
 * takes). A code completion never runs here (its body is the si-pipeline graph runtime).
 */
export function pickWorkGraph(c: HeteroBodyContract, goal: { completion?: string | null; deliverable?: string | null; verb?: string | null }, codeRoot: string,
  fallbackOf: (completion: string) => string | null, exists: (p: string) => boolean = existsSync,
  verbUnitOf: (verb: string) => VerbUnitPick | null = () => null): WorkGraphPick {
  // CHILD-HARNESS-VERB-UNITS: a goal naming a verb walks that ONE verb unit (research · make-doc · verify · execute …) as the body —
  // never next to a completion (one body = one graph) · an unknown verb is refused, never guessed into a composition
  if (goal.verb) {
    if (goal.completion) return { ok: false, refused: `verb ${goal.verb} and completion ${goal.completion} both named — a body walks one graph` };
    const unit = verbUnitOf(goal.verb);
    if (!unit) return { ok: false, refused: `verb ${goal.verb} has no standalone unit in graphs/units/verbs/verbs.yaml` };
    if (!exists(isAbsolute(unit.path) ? unit.path : join(codeRoot, unit.path))) return { ok: false, refused: `verb unit ${unit.path} is missing` };
    return { ok: true, completion: `verb:${unit.verb}`, path: unit.path, fellBackFrom: null, verb: unit };
  }
  const choice = workGraphFor(c, goal);
  if (choice.kind === 'refused') return { ok: false, refused: choice.reason };
  if (choice.kind === 'code') return { ok: false, refused: `completion ${choice.completion} is code work — it runs on the code runtime, not ${c.workGraph.runtime}` };
  const at = (p: string) => (isAbsolute(p) ? p : join(codeRoot, p));
  if (exists(at(choice.path))) return { ok: true, completion: choice.completion, path: choice.path, fellBackFrom: null };
  const fallback = fallbackOf(choice.completion);
  if (fallback && exists(at(fallback))) return { ok: true, completion: choice.completion, path: fallback, fellBackFrom: choice.path };
  return { ok: false, refused: `work graph ${choice.path} is missing and completion ${choice.completion} has no default composition` };
}

/** Same envelope as hand-tab: body paths are defaults; explicit context and prior survive the child door. */
export function workGraphInput(goal: string, ctx: { workdir: string; artifacts: string; goalFile: string; handoffIn: string | null; handoffRef?: HandoffReference | null; context?: unknown; prior?: unknown }): string {
  for (const key of ['context', 'prior'] as const) {
    const value = ctx[key];
    if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value)))
      throw new Error(`child-harness ${key} must be an object`);
  }
  return JSON.stringify({ ask: goal, context: { workdir: ctx.workdir, artifacts: ctx.artifacts, goal_file: ctx.goalFile, ...(ctx.handoffIn ? { handoff_in: ctx.handoffIn, handoff_ref: ctx.handoffRef ?? undefined } : {}), ...(ctx.context as Record<string, unknown> | undefined) }, prior: ctx.prior ?? {} });
}

/** CHILD-HARNESS-VERB-UNITS: a verb unit reads only its declared envelope inputs — the envelope is cut to them. */
export function verbUnitInput(input: string, inputs: readonly string[]): string {
  const all = JSON.parse(input) as Record<string, unknown>;
  return JSON.stringify(Object.fromEntries(inputs.filter((k) => Object.hasOwn(all, k)).map((k) => [k, all[k]])));
}

/**
 * CHILD-HARNESS-VERB-UNITS: a verb unit answers in its run ledger (result · evidence · undo), not in a file — a plain body's «done» is
 * an envelope, so the body files the unit's answer as `verb.<verb>.json` with its elan-artifact@1 envelope in the artifacts dir. The
 * answer is the last node output that carries `result`. No answer → nothing written (the done-artifact check then blocks the body).
 */
export function writeVerbUnitReceipt(input: { bodyId: string; artifactsDir: string; stateRoot: string; graphId: string; graphRunId: string; verb: string; bodyKind?: 'child-harness' | 'subagent' }): string | null {
  if (!/^[A-Za-z0-9._-]+$/.test(input.graphId) || !/^[A-Za-z0-9._-]+$/.test(input.graphRunId) || !/^[a-z][a-z0-9-]*$/.test(input.verb)) return null;
  const { catalog } = shippedVerbCatalog();
  const unit = catalog && standaloneVerbUnit(catalog, input.verb);
  if (!catalog || !unit) return null;
  let contract: { inputs: readonly string[]; outputs: readonly string[]; tools: Record<string, string> };
  let nodes: { nodeId?: unknown; ok?: unknown; output?: unknown }[];
  try {
    const graph = readGraphFile(unit.path) as {
      graph_id: string; nodes: { node_id: string; contract?: { tools?: string } }[];
    };
    const run = JSON.parse(readFileSync(join(input.stateRoot, 'graph-runs', input.graphId, `${input.graphRunId}.json`), 'utf8'));
    // A filename is not proof of run identity or successful completion.
    if (graph.graph_id !== input.graphId || run.graphId !== input.graphId || run.runId !== input.graphRunId || run.status !== 'done') return null;
    contract = { inputs: unit.inputs, outputs: unit.outputs,
      tools: Object.fromEntries(graph.nodes.filter(n => n.contract?.tools).map(n => [n.node_id, n.contract!.tools!])) };
    nodes = Array.isArray(run.nodes) ? run.nodes as typeof nodes : [];
  } catch { return null; }
  const answer = [...nodes].reverse().map((n) => {
    if (n?.ok !== true) return undefined;
    const o = n.output;
    const j = o && typeof o === 'object' && !Array.isArray(o) ? o as Record<string, unknown> : lastJsonObject(o);
    return j && Object.hasOwn(j, 'result') ? { ...j, node: String(n.nodeId) } as Record<string, unknown> & { node: string } : undefined;
  }).find(Boolean);
  if (!answer) return null;
  // Validate the last answer, never fall back to an earlier valid result after a malformed final answer.
  const payload = Object.fromEntries(unit.outputs.filter(k => Object.hasOwn(answer, k)).map(k => [k, answer[k]]));
  if (checkVerbPayload(catalog, unit.verb, 'outputs', payload).length) return null;
  const kind = input.bodyKind ?? CHILD_HARNESS_BODY;
  const name = `verb.${input.verb}`; // elan-artifact@1 ids are dotted
  mkdirSync(input.artifactsDir, { recursive: true });
  writeFileSync(join(input.artifactsDir, `${name}.json`), `${JSON.stringify({ verb: input.verb, graphId: input.graphId, runId: input.graphRunId, node: answer.node,
    ...verbProvenance(input.bodyKind ?? CHILD_HARNESS_BODY, input.bodyId, answer.evidence),
    contract, result: answer.result, evidence: answer.evidence, ...(Object.hasOwn(answer, 'undo') ? { undo: answer.undo } : {}) }, null, 2)}\n`);
  writeFileSync(join(input.artifactsDir, `${name}.artifact.json`), `${JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: name, kind: 'doc',
    title: `${input.verb} unit result`, path: `${name}.json`, producedBy: { elan: kind, template: input.graphId, role: input.verb }, version: 1,
    facts: { verb: input.verb, run_id: input.graphRunId } }, null, 2)}\n`);
  return `${name}.json`;
}

/** Fill the work-graph runtime argv: `{work_graph}` = the graph file · `{work_input}` = the input envelope (both required). */
export function fillWorkGraphArgv(argv: readonly string[], graphFile: string, input: string): string[] {
  if (!argv.some((a) => a.includes('{work_graph}'))) throw new Error('work-graph runtime: the argv has no {work_graph} slot');
  if (!argv.some((a) => a.includes('{work_input}'))) throw new Error('work-graph runtime: the argv has no {work_input} slot');
  return argv.map((a) => a.split('{work_graph}').join(graphFile).split('{work_input}').join(input));
}

/** `eln graph run --json` prints the run state: the last JSON line with `graphId` · `runId` · `status` · `path` (stage = last node). */
export function parseWorkGraphRunEnd(out: string): GraphRunEnd {
  for (const line of out.trim().split('\n').reverse()) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const j = JSON.parse(t) as Record<string, unknown>;
      if (typeof j.status !== 'string' || typeof j.runId !== 'string' || !Array.isArray(j.path)) continue;
      const last = j.path.at(-1);
      return { stage: typeof last === 'string' ? last : null, ok: j.status === 'done', runId: j.runId, prUrl: null, prNumber: null, branch: null,
        detail: typeof j.reason === 'string' && j.reason ? j.reason : null, engine: 'graph', graphRunId: j.runId };
    } catch { /* not JSON */ }
  }
  return { stage: null, ok: false, runId: null, prUrl: null, prNumber: null, branch: null, detail: null, engine: null, graphRunId: null };
}

/** The graph id a work graph's runs are filed under (its `graph_id`, else the file's base name). */
export function workGraphId(graphFile: string, codeRoot: string): string {
  try {
    const doc = readGraphFile(isAbsolute(graphFile) ? graphFile : join(codeRoot, graphFile)) as { graph_id?: unknown } | null;
    if (typeof doc?.graph_id === 'string' && doc.graph_id) return doc.graph_id;
  } catch { /* the base name below */ }
  return graphFile.split('/').at(-1)!.replace(/\.ya?ml$/u, '');
}

/**
 * Every file the body wrote under its artifacts dir (relative · sorted) — the contract's handoff root and the policy's excluded
 * top-level names (state · debug dirs) are never listed. Throws on an unreadable dir or a symbolic link: a handoff that silently
 * drops a file (or follows a link out of the dir) is no handoff.
 */
export function bodyArtifactFiles(artifactsDir: string, handoffTop: string, exclude: readonly string[] = []): string[] {
  const out: string[] = [];
  const skip = new Set([handoffTop, ...exclude]);
  const walk = (dir: string) => {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      const rel = relative(artifactsDir, p);
      if (dir === artifactsDir && skip.has(n)) continue;
      const st = lstatSync(p);
      if (st.isSymbolicLink()) throw new Error(`artifact ${rel} is a symbolic link — refused`);
      if (st.isDirectory()) walk(p); else if (st.isFile()) out.push(rel);
    }
  };
  walk(artifactsDir);
  return out.sort();
}

export type BodyHandoff = { readonly line: string; readonly manifestPath: string | null; readonly reference: HandoffReference | null };

/**
 * The body's handoff at its end, BEFORE cleanup: done → full manifest · a salvage stop (goal timeout · budget) → partial manifest with
 * the stop reason · a supervisor stop or any other end → none (nothing a next body may trust). Never throws — a refusal is the line.
 */
/**
 * ELAN-ENVELOPE-PATH-NORMALIZE — the two contracts a document body answers to disagree on one field: elan-artifact@1 lets `path`
 * be any text (its own example is absolute) while handoff@1 needs a path inside the artifacts dir. 12-06 lecture-prep: the outline
 * Elan wrote `path: <artifactsDir>/lecture-outline.md`, the handoff refused «invalid target path», the body ended blocked and four
 * Elans died «no heavier organ left» with the work done. An absolute path that names a file of this artifacts dir (directly, or by
 * its name after the handback copied the work file in) is rewritten relative before the handoff; anything else is left for the
 * handoff to refuse. Returns the envelope files it rewrote.
 */
export function normalizeEnvelopePaths(artifactsDir: string): string[] {
  const fixed: string[] = [];
  if (!existsSync(artifactsDir)) return fixed;
  for (const name of readdirSync(artifactsDir)) {
    if (!name.endsWith('.artifact.json')) continue;
    const file = join(artifactsDir, name);
    // only a plain file of this dir is ever rewritten (a link could point outside the handoff boundary — left for the handoff to refuse)
    if (!lstatSync(file).isFile()) continue;
    let env: Record<string, unknown>;
    try { env = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; } catch { continue; }
    const p = env.path;
    if (typeof p !== 'string' || !isAbsolute(p)) continue;
    const rel = relative(artifactsDir, p);
    const inside = rel && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel) ? rel : null;
    // by name only when it is the same file (the handback copied the work file in): same bytes, or no other evidence → left as is
    const copy = join(artifactsDir, basename(p));
    const byName = existsSync(copy) && existsSync(p) && readFileSync(copy).equals(readFileSync(p)) ? basename(p) : null;
    const target = inside && existsSync(join(artifactsDir, inside)) ? inside : byName;
    if (!target) continue;
    writeFileSync(file, `${JSON.stringify({ ...env, path: target }, null, 2)}\n`);
    fixed.push(name);
  }
  return fixed;
}

/** Prepare the shared artifact envelope for a committed fleet result (or a no-change receipt). */
export function fileFleetHandoff(artifactsDir: string, base: string, head: string, patch: string): void {
  mkdirSync(artifactsDir, { recursive: true });
  if (patch) writeFileSync(join(artifactsDir, 'result.patch'), patch);
  writeFileSync(join(artifactsDir, 'handoff-receipt.json'), JSON.stringify({ base, head, result: patch ? 'result.patch' : null }));
  writeFileSync(join(artifactsDir, 'handoff-receipt.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'handoff.receipt', kind: 'doc', title: 'Commit handoff', path: 'handoff-receipt.json', producedBy: { elan: 'child-harness', template: 'fleet', role: 'writer' }, version: 1, facts: {} }));
}

export function writeBodyHandoff(c: HeteroBodyContract, input: { artifactsDir: string; node: string; endState: string; stopReason: string | null;
  exclude?: readonly string[]; allowBlocked?: boolean }): BodyHandoff {
  const salvage = input.stopReason !== null && salvageWritesHandoff(c, input.stopReason);
  if (input.stopReason !== null && !salvage) return { line: `handoff none (${input.stopReason.split(':')[0]})`, manifestPath: null, reference: null };
  if (input.stopReason === null && input.endState !== 'done' && !input.allowBlocked) return { line: `handoff none (${input.endState})`, manifestPath: null, reference: null };
  const top = c.handoff.dir.split('/')[0]!;
  try {
    const normalized = normalizeEnvelopePaths(input.artifactsDir);
    const files = existsSync(input.artifactsDir) ? bodyArtifactFiles(input.artifactsDir, top, input.exclude) : [];
    const r = writeHandoffManifest(c, { artifactsDir: input.artifactsDir, node: input.node, body: CHILD_HARNESS_BODY, sourceDir: input.artifactsDir, files,
      ...(salvage ? { partial: true, reason: input.stopReason } : {}) });
    if (!r.ok) return { line: `handoff refused: ${r.refusals.join('; ')}`, manifestPath: null, reference: null };
    return { line: `handoff ${r.manifest.partial ? 'partial ' : ''}${r.manifestPath} (${r.manifest.files.length} files)${normalized.length ? ` · envelope path made relative: ${normalized.join(', ')}` : ''}`, manifestPath: r.manifestPath,
      reference: { artifactsDir: input.artifactsDir, manifestPath: r.manifestPath, manifestSha256: r.manifestSha256 } };
  } catch (error) {
    return { line: `handoff failed: ${error instanceof Error ? error.message : String(error)}`, manifestPath: null, reference: null };
  }
}

/** A «done» body that wrote no handoff is not done: the next body has nothing it may trust (blocked · the handoff line is the reason). */
export function judgeBodyEnd<E extends { state: string; reply: string; reason: string }>(end: E, h: BodyHandoff): E {
  const state = end.state === 'done' && h.manifestPath === null ? 'blocked' : end.state;
  return { ...end, state, reply: end.reply ? `${end.reply}\n${h.line}` : h.line, reason: `${end.reason} · ${h.line}` } as E;
}

/**
 * The receiving body's first step (ELANOUS_HANDOFF_IN): a manifest whose files all match their sha256 → ready · a partial manifest
 * or any refusal (changed · missing · outside · bad manifest) → the contract's partial outcome (rework: back to the maker), with reasons.
 */
export function receiveHandoff(c: HeteroBodyContract, ref: HandoffReference) {
  const v = verifyHandoffManifest(c, ref.artifactsDir, ref.manifestPath, ref.manifestSha256);
  if (!v.ok) return { outcome: c.salvage.partialOutcome, reasons: v.refusals, verified: null };
  if (v.outcome === 'partial') return { outcome: c.salvage.partialOutcome, reasons: [`partial handoff: ${v.manifest.reason ?? 'no reason'}`], verified: null };
  // an empty handoff hands nothing over — never «ready»
  if (v.manifest.files.length === 0) return { outcome: c.salvage.partialOutcome, reasons: ['empty handoff: the maker listed no file'], verified: null };
  return { outcome: 'ready', reasons: [], verified: v };
}
