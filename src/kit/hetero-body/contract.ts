// kit/hetero-body/contract — the heterogeneous body contract hetero-body@1 (graphs/contracts/hetero-body.yaml · HETERO-CONTRACT).
// S: M1 (verbs by default) and M2 (one body adapter) both stopped «needs-decompose»: nothing said which graph a non-code child runs,
//    how the verifier body receives the maker body's files, or what survives a timeout.
// C: every body (mission · ACP · child harness · native) writes to its own folder, so a verifier had no ground to trust a file.
// Q: one reader every body door, the child harness and the graph runner share?
// A: `parseHeteroBodyContract` (refuses an incomplete file) · `workGraphFor` (completion → graphs/work/<completion>.yaml) ·
//    `writeHandoffManifest` / `verifyHandoffManifest` (elanous/handoff@1 · sha256 per file) · `salvageWritesHandoff` · `doorFor`.
// 세 얼굴: 관측 = the manifest (files · sha256 · partial · reason) / 판단 근거 = this contract / 수복과 인계 = every refusal names its file.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { readArtifactEnvelopes } from '../elan-organ/artifact.js';

export type HeteroDoor = 'mission' | 'acp' | 'fleet-child-harness' | 'native';
const DOORS: readonly HeteroDoor[] = ['mission', 'acp', 'fleet-child-harness', 'native'];

export interface HeteroBodyContract {
  readonly schema: 'hetero-body@1';
  readonly workGraph: {
    readonly path: string;
    readonly deliverableCompletion: Readonly<Record<string, string>>;
    readonly codeCompletions: readonly string[];
    readonly runtime: string;
    readonly workdir: 'plain';
    readonly doneArtifact: 'envelope';
  };
  readonly toolCap: { readonly spentOutcome: string; readonly spentReason: string };
  readonly handoff: {
    readonly api: 'elanous/handoff@1';
    readonly dir: string;
    readonly manifest: string;
    readonly envIn: string;
    readonly envOut: string;
    readonly hash: 'sha256';
    readonly maxFiles: number;
    readonly refusals: Readonly<Record<'outside' | 'missing' | 'changed' | 'too_many' | 'bad_manifest', string>>;
  };
  readonly salvage: { readonly onStopPrefixes: readonly string[]; readonly neverOnPrefixes: readonly string[]; readonly partialOutcome: string };
  readonly doors: Readonly<Record<string, HeteroDoor>>;
  readonly refuseUnknownBody: string;
  readonly receiptFields: readonly string[];
}

export const HETERO_BODY_CONTRACT_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'graphs', 'contracts', 'hetero-body.yaml');

const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const texts = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(text);
const fill = (tpl: string, vars: Readonly<Record<string, string | number>>) => tpl.replace(/\{(\w+)\}/gu, (m, k: string) => (k in vars ? String(vars[k]) : m));

/** Parse hetero-body@1 · every missing or mistyped key is listed (never a partial contract). */
export function parseHeteroBodyContract(source: string): { contract: HeteroBodyContract } | { errors: string[] } {
  let doc: unknown;
  try { doc = parse(source); } catch (e) { return { errors: [`yaml: ${(e as Error).message}`] }; }
  if (!obj(doc)) return { errors: ['contract: expected a mapping'] };
  const errors: string[] = [];
  if (doc.schema !== 'hetero-body@1') errors.push('schema: expected hetero-body@1');
  const w = obj(doc.work_graph) ? doc.work_graph : {};
  if (!text(w.path) || !w.path.includes('{completion}')) errors.push('work_graph.path: text with {completion}');
  if (!obj(w.deliverable_completion) || !Object.values(w.deliverable_completion).every(text)) errors.push('work_graph.deliverable_completion: kind → completion');
  if (!texts(w.code_completions)) errors.push('work_graph.code_completions: list');
  if (!text(w.runtime)) errors.push('work_graph.runtime: text');
  if (w.workdir !== 'plain') errors.push('work_graph.workdir: plain');
  if (w.done_artifact !== 'envelope') errors.push('work_graph.done_artifact: envelope');
  const t = obj(doc.tool_cap) ? doc.tool_cap : {};
  if (!text(t.spent_outcome) || !text(t.spent_reason)) errors.push('tool_cap: spent_outcome and spent_reason');
  const h = obj(doc.handoff) ? doc.handoff : {};
  if (h.api !== 'elanous/handoff@1') errors.push('handoff.api: elanous/handoff@1');
  for (const k of ['dir', 'manifest', 'env_in', 'env_out']) if (!text(h[k])) errors.push(`handoff.${k}: text`);
  if (text(h.dir) && !h.dir.includes('{node}')) errors.push('handoff.dir: needs {node}');
  if (h.hash !== 'sha256') errors.push('handoff.hash: sha256');
  if (!Number.isSafeInteger(h.max_files) || (h.max_files as number) < 1) errors.push('handoff.max_files: positive integer');
  const r = obj(h.refusals) ? h.refusals : {};
  for (const k of ['outside', 'missing', 'changed', 'too_many', 'bad_manifest']) if (!text(r[k])) errors.push(`handoff.refusals.${k}: text`);
  const s = obj(doc.salvage) ? doc.salvage : {};
  if (!texts(s.on_stop_prefixes)) errors.push('salvage.on_stop_prefixes: list');
  if (!texts(s.never_on_prefixes)) errors.push('salvage.never_on_prefixes: list');
  if (!text(s.partial_outcome)) errors.push('salvage.partial_outcome: text');
  const d = obj(doc.doors) ? doc.doors : {};
  if (!Object.keys(d).length) errors.push('doors: body → door');
  for (const [body, door] of Object.entries(d)) if (!DOORS.includes(door as HeteroDoor)) errors.push(`doors.${body}: one of ${DOORS.join(' · ')}`);
  if (!text(doc.refuse_unknown_body)) errors.push('refuse_unknown_body: text');
  const rc = obj(doc.receipt) ? doc.receipt : {};
  if (!texts(rc.fields) || !rc.fields.includes('body') || !rc.fields.includes('handoff')) errors.push('receipt.fields: list with body and handoff');
  if (errors.length) return { errors };
  return { contract: {
    schema: 'hetero-body@1',
    workGraph: { path: w.path as string, deliverableCompletion: w.deliverable_completion as Record<string, string>, codeCompletions: w.code_completions as string[],
      runtime: w.runtime as string, workdir: 'plain', doneArtifact: 'envelope' },
    toolCap: { spentOutcome: t.spent_outcome as string, spentReason: t.spent_reason as string },
    handoff: { api: 'elanous/handoff@1', dir: h.dir as string, manifest: h.manifest as string, envIn: h.env_in as string, envOut: h.env_out as string,
      hash: 'sha256', maxFiles: h.max_files as number, refusals: r as HeteroBodyContract['handoff']['refusals'] },
    salvage: { onStopPrefixes: s.on_stop_prefixes as string[], neverOnPrefixes: s.never_on_prefixes as string[], partialOutcome: s.partial_outcome as string },
    doors: d as Record<string, HeteroDoor>,
    refuseUnknownBody: doc.refuse_unknown_body as string,
    receiptFields: rc.fields as string[],
  } };
}

/** Read the shipped contract — a broken file throws with every error (a body never runs on a half contract). */
export function loadHeteroBodyContract(path = HETERO_BODY_CONTRACT_PATH): HeteroBodyContract {
  const parsed = parseHeteroBodyContract(readFileSync(path, 'utf8'));
  if ('errors' in parsed) throw new Error(`hetero-body contract ${path}: ${parsed.errors.join('; ')}`);
  return parsed.contract;
}

export type WorkGraphChoice =
  | { readonly kind: 'work-graph'; readonly completion: string; readonly path: string; readonly runtime: string }
  | { readonly kind: 'code'; readonly completion: string }
  | { readonly kind: 'refused'; readonly reason: string };

/** Which graph a child body walks: the goal's completion, else its deliverable kind's completion. Code stays on si-pipeline. */
export function workGraphFor(c: HeteroBodyContract, goal: { readonly completion?: string | null; readonly deliverable?: string | null }): WorkGraphChoice {
  const completion = goal.completion ?? (goal.deliverable === 'code' ? c.workGraph.codeCompletions[0] : goal.deliverable ? c.workGraph.deliverableCompletion[goal.deliverable] : undefined);
  if (!completion) return { kind: 'refused', reason: `no completion for deliverable ${goal.deliverable ?? '(none)'} (work_graph.deliverable_completion: ${Object.keys(c.workGraph.deliverableCompletion).join(' · ')})` };
  if (c.workGraph.codeCompletions.includes(completion)) return { kind: 'code', completion };
  return { kind: 'work-graph', completion, path: fill(c.workGraph.path, { completion }), runtime: c.workGraph.runtime };
}

export interface HandoffFile { readonly path: string; readonly sha256: string; readonly bytes: number }
export interface HandoffManifest {
  readonly apiVersion: 'elanous/handoff@1';
  readonly node: string;
  readonly from: { readonly body: string; readonly door: HeteroDoor };
  readonly files: readonly HandoffFile[];
  readonly envelopes: readonly string[];
  readonly partial: boolean;
  readonly reason: string | null;
}

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const inside = (root: string, rel: string) => {
  if (!rel || isAbsolute(rel)) return false;
  const n = normalize(rel);
  return n !== '..' && !n.startsWith(`..${sep}`) && !relative(root, join(root, n)).startsWith('..');
};

/** The handoff dir and manifest path of one maker node under the run's artifacts dir. */
export function handoffPaths(c: HeteroBodyContract, artifactsDir: string, node: string): { dir: string; manifest: string; files: string } {
  const dir = join(artifactsDir, fill(c.handoff.dir, { node }));
  return { dir, manifest: join(dir, c.handoff.manifest), files: join(dir, 'files') };
}

/**
 * Hand a maker body's files over: copy each listed file (relative to `sourceDir`) into the handoff dir, hash the COPY, and write
 * elanous/handoff@1. `partial` + `reason` = a salvage handoff (timeout · budget). Refused → nothing is written.
 */
export function writeHandoffManifest(c: HeteroBodyContract, input: {
  readonly artifactsDir: string; readonly node: string; readonly body: string; readonly sourceDir: string; readonly files: readonly string[];
  readonly partial?: boolean; readonly reason?: string | null;
}): { ok: true; manifestPath: string; manifest: HandoffManifest } | { ok: false; refusals: string[] } {
  const picked = doorFor(c, input.body);
  if ('refused' in picked) return { ok: false, refusals: [picked.refused] };
  const door = picked.door;
  if (input.files.length > c.handoff.maxFiles) return { ok: false, refusals: [fill(c.handoff.refusals.too_many, { count: input.files.length, max: c.handoff.maxFiles })] };
  const refusals: string[] = [];
  for (const f of input.files) {
    if (!inside(input.sourceDir, f)) refusals.push(fill(c.handoff.refusals.outside, { file: f }));
    else if (!existsSync(join(input.sourceDir, f)) || !statSync(join(input.sourceDir, f)).isFile()) refusals.push(fill(c.handoff.refusals.missing, { file: f }));
  }
  if (refusals.length) return { ok: false, refusals };
  const p = handoffPaths(c, input.artifactsDir, input.node);
  mkdirSync(p.files, { recursive: true });
  const files: HandoffFile[] = input.files.map((f) => {
    const to = join(p.files, normalize(f));
    mkdirSync(dirname(to), { recursive: true });
    cpSync(join(input.sourceDir, f), to);
    return { path: normalize(f), sha256: sha256(to), bytes: statSync(to).size };
  });
  const envelopes = readArtifactEnvelopes(input.sourceDir).envelopes.map((e) => e.id);
  const manifest: HandoffManifest = { apiVersion: 'elanous/handoff@1', node: input.node, from: { body: input.body, door }, files, envelopes,
    partial: input.partial === true, reason: input.reason ?? null };
  writeFileSync(p.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  return { ok: true, manifestPath: p.manifest, manifest };
}

/** The receiving body's check: the manifest is handoff@1 and every file is there with the maker's sha256. */
export function verifyHandoffManifest(c: HeteroBodyContract, manifestPath: string):
  { ok: true; manifest: HandoffManifest; root: string; outcome: 'ready' | 'partial' } | { ok: false; refusals: string[] } {
  let m: unknown;
  try { m = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch (e) {
    return { ok: false, refusals: [fill(c.handoff.refusals.bad_manifest, { path: manifestPath, why: (e as Error).message })] };
  }
  const bad = (why: string) => ({ ok: false as const, refusals: [fill(c.handoff.refusals.bad_manifest, { path: manifestPath, why })] });
  if (!obj(m) || m.apiVersion !== 'elanous/handoff@1') return bad('apiVersion');
  if (!Array.isArray(m.files) || !m.files.every((f) => obj(f) && text(f.path) && text(f.sha256) && Number.isSafeInteger(f.bytes))) return bad('files');
  if (m.files.length > c.handoff.maxFiles) return { ok: false, refusals: [fill(c.handoff.refusals.too_many, { count: m.files.length, max: c.handoff.maxFiles })] };
  const root = join(dirname(manifestPath), 'files');
  const refusals: string[] = [];
  for (const f of m.files as HandoffFile[]) {
    if (!inside(root, f.path)) { refusals.push(fill(c.handoff.refusals.outside, { file: f.path })); continue; }
    const at = join(root, f.path);
    if (!existsSync(at)) { refusals.push(fill(c.handoff.refusals.missing, { file: f.path })); continue; }
    const got = sha256(at);
    if (got !== f.sha256) refusals.push(fill(c.handoff.refusals.changed, { file: f.path, want: f.sha256.slice(0, 12), got: got.slice(0, 12) }));
  }
  if (refusals.length) return { ok: false, refusals };
  const manifest = m as unknown as HandoffManifest;
  return { ok: true, manifest, root, outcome: manifest.partial ? 'partial' : 'ready' };
}

/** A stopped body writes a partial handoff before cleanup only for these stop reasons (a supervisor's abort never). */
export function salvageWritesHandoff(c: HeteroBodyContract, stopReason: string | null): boolean {
  if (!stopReason) return false;
  if (c.salvage.neverOnPrefixes.some((p) => stopReason.startsWith(p))) return false;
  return c.salvage.onStopPrefixes.some((p) => stopReason.startsWith(p));
}

/** body → door · an unknown body is refused with the contract's line (never guessed). */
export function doorFor(c: HeteroBodyContract, body: string): { door: HeteroDoor } | { refused: string } {
  const door = c.doors[body];
  return door ? { door } : { refused: fill(c.refuseUnknownBody, { body, known: Object.keys(c.doors).join(' · ') }) };
}
