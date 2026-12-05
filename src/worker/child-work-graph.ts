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
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  salvageWritesHandoff, verifyHandoffManifest, workGraphFor, writeHandoffManifest, type HeteroBodyContract,
} from '../kit/hetero-body/contract.js';
import type { GraphRunEnd } from './child-harness-graph.js';

/** The body name the child-harness door has in the contract's doors (graphs/contracts/hetero-body.yaml). */
export const CHILD_HARNESS_BODY = 'child-harness';

export type WorkGraphPick =
  | { readonly ok: true; readonly completion: string; readonly path: string; readonly fellBackFrom: string | null }
  | { readonly ok: false; readonly refused: string };

/**
 * Which work graph this body walks: `params.completion` wins over the deliverable kind (contract `workGraphFor`). A missing
 * graphs/work/<completion>.yaml falls back to that completion's DEFAULT_HANDS composition (task-hand · the same fallback a card
 * takes). A code completion never runs here (its body is the si-pipeline graph runtime).
 */
export function pickWorkGraph(c: HeteroBodyContract, goal: { completion?: string | null; deliverable?: string | null }, codeRoot: string,
  fallbackOf: (completion: string) => string | null, exists: (p: string) => boolean = existsSync): WorkGraphPick {
  const choice = workGraphFor(c, goal);
  if (choice.kind === 'refused') return { ok: false, refused: choice.reason };
  if (choice.kind === 'code') return { ok: false, refused: `completion ${choice.completion} is code work — it runs on the code runtime, not ${c.workGraph.runtime}` };
  const at = (p: string) => (isAbsolute(p) ? p : join(codeRoot, p));
  if (exists(at(choice.path))) return { ok: true, completion: choice.completion, path: choice.path, fellBackFrom: null };
  const fallback = fallbackOf(choice.completion);
  if (fallback && exists(at(fallback))) return { ok: true, completion: choice.completion, path: fallback, fellBackFrom: choice.path };
  return { ok: false, refused: `work graph ${choice.path} is missing and completion ${choice.completion} has no default composition` };
}

/** The graph-run input envelope every work unit reads ({ask, context, prior} — task-hand's graph-run launch shape). */
export function workGraphInput(goal: string, ctx: { workdir: string; artifacts: string; goalFile: string; handoffIn: string | null }): string {
  return JSON.stringify({ ask: goal, context: { workdir: ctx.workdir, artifacts: ctx.artifacts, goal_file: ctx.goalFile, ...(ctx.handoffIn ? { handoff_in: ctx.handoffIn } : {}) }, prior: {} });
}

/** Fill the work-graph runtime argv: `{work_graph}` = the graph file · `{work_input}` = the input envelope (both required). */
export function fillWorkGraphArgv(argv: readonly string[], graphFile: string, input: string): string[] {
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
    const doc = parseYaml(readFileSync(isAbsolute(graphFile) ? graphFile : join(codeRoot, graphFile), 'utf8')) as { graph_id?: unknown } | null;
    if (typeof doc?.graph_id === 'string' && doc.graph_id) return doc.graph_id;
  } catch { /* the base name below */ }
  return graphFile.split('/').at(-1)!.replace(/\.ya?ml$/u, '');
}

/** Every file the body wrote under its artifacts dir (relative · sorted) — the contract's handoff root itself is never listed. */
export function bodyArtifactFiles(artifactsDir: string, handoffTop: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      const p = join(dir, n);
      const rel = relative(artifactsDir, p);
      if (rel === handoffTop || rel.startsWith(`${handoffTop}${sep}`)) continue;
      const st = statSync(p);
      if (st.isDirectory()) walk(p); else if (st.isFile()) out.push(rel);
    }
  };
  walk(artifactsDir);
  return out.sort();
}

export type BodyHandoff = { readonly line: string; readonly manifestPath: string | null };

/**
 * The body's handoff at its end, BEFORE cleanup: done → full manifest · a salvage stop (goal timeout · budget) → partial manifest with
 * the stop reason · a supervisor stop or any other end → none (nothing a next body may trust). Never throws — a refusal is the line.
 */
export function writeBodyHandoff(c: HeteroBodyContract, input: { artifactsDir: string; node: string; endState: string; stopReason: string | null }): BodyHandoff {
  const salvage = input.stopReason !== null && salvageWritesHandoff(c, input.stopReason);
  if (input.stopReason !== null && !salvage) return { line: `handoff none (${input.stopReason.split(':')[0]})`, manifestPath: null };
  if (input.stopReason === null && input.endState !== 'done') return { line: `handoff none (${input.endState})`, manifestPath: null };
  const top = c.handoff.dir.split('/')[0]!;
  try {
    const files = existsSync(input.artifactsDir) ? bodyArtifactFiles(input.artifactsDir, top) : [];
    const r = writeHandoffManifest(c, { artifactsDir: input.artifactsDir, node: input.node, body: CHILD_HARNESS_BODY, sourceDir: input.artifactsDir, files,
      ...(salvage ? { partial: true, reason: input.stopReason } : {}) });
    if (!r.ok) return { line: `handoff refused: ${r.refusals.join('; ')}`, manifestPath: null };
    return { line: `handoff ${r.manifest.partial ? 'partial ' : ''}${r.manifestPath} (${r.manifest.files.length} files)`, manifestPath: r.manifestPath };
  } catch (error) {
    return { line: `handoff failed: ${error instanceof Error ? error.message : String(error)}`, manifestPath: null };
  }
}

/**
 * The receiving body's first step (ELANOUS_HANDOFF_IN): a manifest whose files all match their sha256 → ready · a partial manifest
 * or any refusal (changed · missing · outside · bad manifest) → the contract's partial outcome (rework: back to the maker), with reasons.
 */
export function receiveHandoff(c: HeteroBodyContract, manifestPath: string): { outcome: 'ready' | string; reasons: string[]; root: string | null } {
  const v = verifyHandoffManifest(c, manifestPath);
  if (!v.ok) return { outcome: c.salvage.partialOutcome, reasons: v.refusals, root: null };
  if (v.outcome === 'partial') return { outcome: c.salvage.partialOutcome, reasons: [`partial handoff: ${v.manifest.reason ?? 'no reason'}`], root: v.root };
  return { outcome: 'ready', reasons: [], root: v.root };
}
