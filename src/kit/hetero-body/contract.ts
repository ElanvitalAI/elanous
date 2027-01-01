// kit/hetero-body/contract — the heterogeneous body contract hetero-body@1 (graphs/contracts/hetero-body.yaml · HETERO-CONTRACT).
// S: M1 (verbs by default) and M2 (one body adapter) both stopped «needs-decompose»: nothing said which graph a non-code child runs,
//    how the verifier body receives the maker body's files, or what survives a timeout.
// C: every body (mission · ACP · child harness · native) writes to its own folder, so a verifier had no ground to trust a file.
// Q: one reader every body door, the child harness and the graph runner share?
// A: `parseHeteroBodyContract` (refuses an incomplete file) · `workGraphFor` (completion → graphs/work/<completion>.yaml) ·
//    `writeHandoffManifest` / `verifyHandoffManifest` (elanous/handoff@1 · sha256 per file) · `salvageWritesHandoff` · `doorFor`.
// 세 얼굴: 관측 = the manifest (files · sha256 · partial · reason) / 판단 근거 = this contract / 수복과 인계 = every refusal names its file.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { parseArtifactEnvelope } from '../elan-organ/artifact.js';
import { HandoffDirectory } from './directory.js';

export type HeteroDoor = 'mission' | 'acp' | 'fleet-child-harness' | 'native' | 'subagent';
const DOORS: readonly HeteroDoor[] = ['mission', 'acp', 'fleet-child-harness', 'native', 'subagent'];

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
  /** Bodies that may be launched now and hand back a CODE branch through the fleet batch door (`--kind <body>`), in takeover order. */
  readonly codeSlice: readonly string[];
  /** Every union member the contract names, in takeover order. */
  readonly members: readonly UnionMemberBody[];
  readonly refuseUnknownBody: string;
  readonly receiptFields: readonly string[];
  /** Why a body try did not end ok — first matching class wins (case-insensitive phrases on word edges). */
  readonly probeReasons: readonly ProbeReason[];
  /** The harness writes an envelope per deliverable when the body wrote none (envelope_fallback). */
  readonly envelopeFallback: { readonly department: string; readonly by: string; readonly defaultKind: string; readonly kinds: Readonly<Record<string, string>> };
}
export interface UnionMemberBody {
  readonly body: string; readonly state: 'on' | 'registered'; readonly order: number; readonly launch: string; readonly needs: string;
  readonly why?: string; readonly proof?: string; readonly conditions?: readonly string[];
}
export interface ProbeReason { readonly class: string; readonly startFailure: boolean; readonly phrases: readonly string[] }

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
  if (text(w.path) && (!inside(w.path) || dirname(w.path).includes('{completion}'))) errors.push('work_graph.path: completion must be in the filename of a relative path');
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
  const members: UnionMemberBody[] = [];
  // A contract written before the members had rows lists the bodies that are on, in their order. It keeps that meaning.
  const listed = Array.isArray(doc.code_slice) ? doc.code_slice as unknown[] : null;
  if (listed ? !listed.length || !listed.every(b => text(b) && Object.hasOwn(d, b)) : !obj(doc.code_slice) || !Object.keys(doc.code_slice).length) errors.push('code_slice: body → row, or a list of bodies that have a door');
  else for (const [i, body] of (listed as string[] ?? []).entries()) members.push({ body, state: 'on', order: i + 1, launch: `eln fleet batch --kind ${body}`, needs: 'not said' });
  for (const [body, row] of Object.entries(obj(doc.code_slice) ? doc.code_slice : {})) {
    if (!obj(row) || !['on', 'registered'].includes(row.state as string) || !Number.isSafeInteger(row.order) || !text(row.launch) || !text(row.needs)
      || (row.state === 'registered' && (!text(row.why) || !text(row.proof))) || (row.conditions !== undefined && !texts(row.conditions)))
      errors.push(`code_slice.${body}: { state: on or registered, order, launch, needs } · a registered body also why and proof`);
    else members.push({ ...row, body } as unknown as UnionMemberBody);
  }
  members.sort((a, b) => a.order - b.order);
  if (!text(doc.refuse_unknown_body)) errors.push('refuse_unknown_body: text');
  const rc = obj(doc.receipt) ? doc.receipt : {};
  if (!texts(rc.fields) || !rc.fields.includes('body') || !rc.fields.includes('handoff')) errors.push('receipt.fields: list with body and handoff');
  const probeReasons: ProbeReason[] = [];
  if (!Array.isArray(doc.probe_reasons) || !doc.probe_reasons.length) errors.push('probe_reasons: list of { class, start_failure, phrases }');
  else for (const [i, row] of doc.probe_reasons.entries()) {
    if (!obj(row) || !text(row.class) || typeof row.start_failure !== 'boolean' || !texts(row.phrases)) { errors.push(`probe_reasons[${i}]: { class, start_failure, phrases }`); continue; }
    probeReasons.push({ class: row.class, startFailure: row.start_failure, phrases: row.phrases });
  }
  const ef = obj(doc.envelope_fallback) ? doc.envelope_fallback : {};
  if (!text(ef.department) || !/^[a-z][a-z0-9_-]*$/u.test(ef.department) || !text(ef.by) || !text(ef.default_kind) || !obj(ef.kinds) || !Object.values(ef.kinds).every(text))
    errors.push('envelope_fallback: { department (lowercase), by, default_kind, kinds: ext → kind }');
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
    codeSlice: members.filter(m => m.state === 'on').map(m => m.body), members,
    refuseUnknownBody: doc.refuse_unknown_body as string,
    receiptFields: rc.fields as string[],
    probeReasons,
    envelopeFallback: { department: ef.department as string, by: ef.by as string, defaultKind: ef.default_kind as string, kinds: ef.kinds as Record<string, string> },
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
  const completion = goal.completion ?? (goal.deliverable === 'code' ? c.workGraph.codeCompletions[0] : goal.deliverable && Object.hasOwn(c.workGraph.deliverableCompletion, goal.deliverable) ? c.workGraph.deliverableCompletion[goal.deliverable] : undefined);
  if (!completion) return { kind: 'refused', reason: `no completion for deliverable ${goal.deliverable ?? '(none)'} (work_graph.deliverable_completion: ${Object.keys(c.workGraph.deliverableCompletion).join(' · ')})` };
  if (!/^[a-z][a-z0-9-]*$/u.test(completion)) return { kind: 'refused', reason: 'Invalid work graph completion' };
  if (c.workGraph.codeCompletions.includes(completion)) return { kind: 'code', completion };
  const path = fill(c.workGraph.path, { completion });
  if (!inside(path) || dirname(normalize(path)) !== dirname(normalize(c.workGraph.path))) {
    return { kind: 'refused', reason: 'Work graph path is outside its configured directory' };
  }
  return { kind: 'work-graph', completion, path, runtime: c.workGraph.runtime };
}

/** Publication metadata carried in run state, independently of the handoff files. */
export interface HandoffReference {
  readonly artifactsDir: string;
  readonly manifestPath: string;
  readonly manifestSha256: string;
}

export function parseHandoffReference(value: unknown): HandoffReference | null {
  if (!obj(value) || !text(value.artifactsDir) || !isAbsolute(value.artifactsDir)
    || !text(value.manifestPath) || !isAbsolute(value.manifestPath)
    || typeof value.manifestSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(value.manifestSha256)) return null;
  return { artifactsDir: value.artifactsDir, manifestPath: value.manifestPath, manifestSha256: value.manifestSha256 };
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

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const inside = (rel: string) => {
  const path = normalize(rel);
  return !isAbsolute(rel) && !rel.includes('\0') && !rel.includes(':') && (sep === '\\' || !rel.includes('\\'))
    && path !== '.' && path !== '..' && !path.startsWith(`..${sep}`);
};
const nodeId = (node: unknown): node is string => typeof node === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(node);
const envelopeFile = (path: string) => !path.includes(sep) && path.endsWith('.artifact.json');

function envelopeProblem(envelopes: ReadonlyMap<string, string>, files: ReadonlySet<string>, partial: boolean): string | undefined {
  if (!partial && !envelopes.size) return 'A completed handoff requires an artifact envelope';
  for (const [id, target] of envelopes) {
    if (!inside(target)) return `Artifact envelope ${id} has an invalid target path`;
    if (!partial && !files.has(normalize(target))) return `Artifact envelope ${id} is missing its target file`;
  }
}

/** The handoff dir and manifest path of one maker node under the run's artifacts dir. */
export function handoffPaths(c: HeteroBodyContract, artifactsDir: string, node: string): { dir: string; manifest: string; files: string } {
  const subdir = fill(c.handoff.dir, { node });
  if (!nodeId(node) || !inside(subdir) || !inside(c.handoff.manifest) || dirname(c.handoff.manifest) !== '.') {
    throw new Error('Invalid handoff node or path');
  }
  const dir = join(artifactsDir, subdir);
  const manifest = join(dir, c.handoff.manifest);
  const files = join(dir, 'files');
  if (manifest === files) throw new Error('Invalid handoff manifest path');
  return { dir, manifest, files };
}

/** Publish the complete handoff directory in one rename. A published node is immutable. */
export function writeHandoffManifest(c: HeteroBodyContract, input: {
  readonly artifactsDir: string; readonly node: string; readonly body: string; readonly sourceDir: string; readonly files: readonly string[];
  readonly partial?: boolean; readonly reason?: string | null;
}): { ok: true; manifestPath: string; manifestSha256: string; manifest: HandoffManifest } | { ok: false; refusals: string[] } {
  const picked = doorFor(c, input.body);
  if ('refused' in picked) return { ok: false, refusals: [picked.refused] };
  const refuse = (why: string) => ({ ok: false as const, refusals: [why] });
  let source: HandoffDirectory | undefined;
  let trustedParent: HandoffDirectory | undefined;
  let publishParent: HandoffDirectory | undefined;
  try {
    const p = handoffPaths(c, input.artifactsDir, input.node);
    const paths = new Set<string>();
    for (const file of input.files) {
      if (!inside(file)) return refuse(fill(c.handoff.refusals.outside, { file }));
      paths.add(normalize(file));
    }

    source = HandoffDirectory.open(input.sourceDir);
    // 내부 문서: an envelope already in the folder rides along only when it names a file of THIS handoff — in a
    // folder several makers share, an earlier maker's envelope (its target not in this list) belongs to that maker's handoff, not this one
    // (12-06: the second maker's handoff was refused «envelope … is missing its target file»). An envelope this turn wrote is always in.
    const listed = new Set(paths);
    for (const name of source.entries().filter(envelopeFile).sort()) {
      if (listed.has(name)) continue;
      // read through the no-follow door (a symlinked envelope still refuses the handoff) · a malformed one still rides in and is refused below
      const e = parseArtifactEnvelope(source.readFile(name).toString('utf8'));
      if (!('envelope' in e) || !inside(e.envelope.path) || listed.has(normalize(e.envelope.path))) paths.add(name);
    }
    if (paths.size > c.handoff.maxFiles) return refuse(fill(c.handoff.refusals.too_many, { count: paths.size, max: c.handoff.maxFiles }));

    const root = resolve(input.artifactsDir);
    const parent = dirname(root);
    trustedParent = HandoffDirectory.open(parent);
    const destination = relative(parent, resolve(p.dir));
    const envelopes = new Map<string, string>();
    // The staging directory is private and lives under the trusted run parent, outside the maker's tree.
    const stagingName = trustedParent.stage();
    let staging: HandoffDirectory | undefined;
    let published = false;
    try {
      staging = trustedParent.directory(stagingName);
      const files: HandoffFile[] = [];
      const stagedFiles = relative(p.dir, p.files);
      staging.directory(stagedFiles, true).close();
      for (const file of [...paths].sort()) {
        const data = source.readFile(file);
        if (envelopeFile(file)) {
          const parsed = parseArtifactEnvelope(data.toString('utf8'));
          if ('errors' in parsed) return refuse(fill(c.handoff.refusals.bad_manifest, { path: file, why: parsed.errors.join(', ') }));
          if (envelopes.has(parsed.envelope.id)) return refuse(fill(c.handoff.refusals.bad_manifest, { path: file, why: 'duplicate envelope ID' }));
          envelopes.set(parsed.envelope.id, parsed.envelope.path);
        }
        staging.writeFile(join(stagedFiles, file), data);
        files.push({ path: file, sha256: sha256(data), bytes: data.length });
      }
      const partial = input.partial === true;
      const problem = envelopeProblem(envelopes, paths, partial);
      if (problem) return refuse(fill(c.handoff.refusals.bad_manifest, { path: p.manifest, why: problem }));
      const manifest: HandoffManifest = { apiVersion: c.handoff.api, node: input.node, from: { body: input.body, door: picked.door }, files,
        envelopes: [...envelopes.keys()], partial, reason: input.reason ?? null };
      const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
      const manifestSha256 = sha256(manifestBytes);
      staging.writeFile(c.handoff.manifest, manifestBytes);
      publishParent = trustedParent.directory(dirname(destination), true);
      try {
        trustedParent.publish(stagingName, publishParent, basename(destination));
        published = true;
      } catch (e) {
        // A racing writer or retry may have already published the same handoff.
        const previous = verifyHandoffManifest(c, input.artifactsDir, p.manifest, manifestSha256);
        if (!previous.ok) throw e;
      }
      return { ok: true, manifestPath: p.manifest, manifestSha256, manifest };
    } finally {
      staging?.close();
      if (!published) trustedParent.discard(stagingName);
    }
  } catch (e) {
    return refuse(fill(c.handoff.refusals.bad_manifest, { path: input.node, why: (e as Error).message }));
  } finally {
    publishParent?.close();
    trustedParent?.close();
    source?.close();
  }
}

/** The caller supplies the publication digest from trusted run state, independently of the handoff directory. */
export function verifyHandoffManifest(c: HeteroBodyContract, artifactsDir: string, manifestPath: string, manifestSha256: string):
  { ok: true; manifest: HandoffManifest; readManifest(): Buffer; readFile(path: string): Buffer | undefined; outcome: 'ready' | 'partial' } | { ok: false; refusals: string[] } {
  const bad = (why: string) => ({ ok: false as const, refusals: [fill(c.handoff.refusals.bad_manifest, { path: manifestPath, why })] });
  let root: HandoffDirectory | undefined;
  let files: HandoffDirectory | undefined;
  try {
    const manifestRel = relative(resolve(artifactsDir), resolve(manifestPath));
    if (!inside(manifestRel)) return bad('manifest is outside the run artifacts directory');
    root = HandoffDirectory.open(artifactsDir);
    const manifestBytes = root.readFile(manifestRel);
    if (sha256(manifestBytes) !== manifestSha256) return bad('manifest digest differs from the published handoff');
    const m: unknown = JSON.parse(manifestBytes.toString('utf8'));
    if (!obj(m) || m.apiVersion !== c.handoff.api || !nodeId(m.node) || typeof m.partial !== 'boolean'
      || (m.reason !== null && typeof m.reason !== 'string')) return bad('metadata');
    if (!obj(m.from) || !text(m.from.body) || !Object.hasOwn(c.doors, m.from.body) || m.from.door !== c.doors[m.from.body]) return bad('from');
    if (!Array.isArray(m.envelopes) || !m.envelopes.every(text) || new Set(m.envelopes).size !== m.envelopes.length) return bad('envelopes');
    if (!Array.isArray(m.files) || !m.files.every((f) => obj(f) && text(f.path) && typeof f.sha256 === 'string'
      && /^[a-f0-9]{64}$/u.test(f.sha256) && typeof f.bytes === 'number' && Number.isSafeInteger(f.bytes) && f.bytes >= 0)) return bad('files');
    if (m.files.length > c.handoff.maxFiles) return { ok: false, refusals: [fill(c.handoff.refusals.too_many, { count: m.files.length, max: c.handoff.maxFiles })] };
    const p = handoffPaths(c, resolve(artifactsDir), m.node);
    if (p.manifest !== resolve(manifestPath)) return bad('manifest path does not match its node');
    files = root.directory(relative(resolve(artifactsDir), p.files));
    const checked = new Map<string, Buffer>();
    const envelopes = new Map<string, string>();
    const refusals: string[] = [];
    for (const f of m.files as HandoffFile[]) {
      if (!inside(f.path) || normalize(f.path) !== f.path || checked.has(f.path)) return bad('invalid or duplicate file path');
      const data = files.readFile(f.path);
      checked.set(f.path, data);
      const got = sha256(data);
      if (got !== f.sha256) refusals.push(fill(c.handoff.refusals.changed, { file: f.path, want: f.sha256.slice(0, 12), got: got.slice(0, 12) }));
      else if (data.length !== f.bytes) return bad(`byte count differs for ${f.path}`);
      else if (envelopeFile(f.path)) {
        const parsed = parseArtifactEnvelope(data.toString('utf8'));
        if ('errors' in parsed || envelopes.has(parsed.envelope.id)) return bad(`invalid or duplicate envelope in ${f.path}`);
        envelopes.set(parsed.envelope.id, parsed.envelope.path);
      }
    }
    if (refusals.length) return { ok: false, refusals };
    if (envelopes.size !== m.envelopes.length || !m.envelopes.every((id) => envelopes.has(id))) return bad('envelopes do not match delivered files');
    const problem = envelopeProblem(envelopes, new Set(checked.keys()), m.partial);
    if (problem) return bad(problem);
    const manifest = m as unknown as HandoffManifest;
    return { ok: true, manifest, readManifest: () => Buffer.from(manifestBytes), readFile(path) {
      const data = checked.get(path);
      return data && Buffer.from(data);
    }, outcome: manifest.partial ? 'partial' : 'ready' };
  } catch (e) {
    return bad((e as Error).message);
  } finally {
    files?.close();
    root?.close();
  }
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
  return Object.hasOwn(c.doors, body) ? { door } : { refused: fill(c.refuseUnknownBody, { body, known: Object.keys(c.doors).join(' · ') }) };
}

/** The batch kind that runs this body and hands its CODE branch back. A body that cannot is refused before anything starts. */
export function codeSliceBody(c: HeteroBodyContract, body: string): string {
  const known = c.members.find(m => m.body === body);
  if (known?.state === 'registered') throw new Error(`body ${body} is registered and not launched yet: ${known.why} (turn it on in graphs/contracts/hetero-body.yaml code_slice.${body}.state after the scene ${known.proof} is green)`);
  if (!known) throw new Error(`body ${body} hands back no CODE slice (graphs/contracts/hetero-body.yaml code_slice: ${c.codeSlice.join(' · ')})`);
  return body;
}

const edge = (p: string): string => {
  const esc = p.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return `${/^\w/u.test(p) ? '\\b' : ''}${esc}${/\w$/u.test(p) ? '\\b' : ''}`;
};
const probeMatchers = new WeakMap<HeteroBodyContract, { reason: ProbeReason; re: RegExp }[]>();
/** The probe reason a body's failure text names (first matching row of probe_reasons) — null = none (a plain error). */
export function probeReasonOf(c: HeteroBodyContract, failure: string): ProbeReason | null {
  let m = probeMatchers.get(c);
  if (!m) { m = c.probeReasons.map((reason) => ({ reason, re: new RegExp(reason.phrases.map(edge).join('|'), 'iu') })); probeMatchers.set(c, m); }
  return m.find((x) => x.re.test(failure))?.reason ?? null;
}

/** HETERO-ENVELOPE-FALLBACK: the envelopes the harness writes for deliverables a body left without one — one per file, id
 *  «<department>.<stem>» (lowercase · unique · never an existing file name), kind from the extension table. Pure (the caller writes). */
export function fallbackEnvelopes(c: HeteroBodyContract, files: readonly string[], producedBy: { readonly body: string; readonly node: string },
  taken: (name: string) => boolean = () => false): { file: string; envelope: Record<string, unknown> }[] {
  const ef = c.envelopeFallback;
  const used = new Set<string>();
  const out: { file: string; envelope: Record<string, unknown> }[] = [];
  for (const path of files) {
    if (envelopeFile(path)) continue;
    const base = path.split(/[\\/]/u).pop() ?? path;
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
    const stem = (dot > 0 ? base.slice(0, dot) : base).toLowerCase().replace(/[^a-z0-9_-]+/gu, '-').replace(/^[^a-z]+/u, '') || 'file';
    let id = `${ef.department}.${stem}`;
    for (let n = 2; used.has(id) || taken(`${id}.artifact.json`); n++) id = `${ef.department}.${stem}-${n}`;
    used.add(id);
    out.push({ file: `${id}.artifact.json`, envelope: { apiVersion: 'elanous/elan-artifact@1', id, kind: ef.kinds[ext] ?? ef.defaultKind, title: base, path,
      producedBy: { elan: ef.by, template: producedBy.body, role: producedBy.node }, version: 1, facts: { envelope_by: ef.by } } });
  }
  return out;
}
