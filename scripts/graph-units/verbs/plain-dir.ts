// HETERO-M1-VERB-PLAIN-DIR — the make-doc / verify verb recipes in a plain folder (hetero-body@1 · graphs/contracts/hetero-body.yaml).
// S: since #42896 a non-code child body walks graphs/work/<completion>.yaml in its plain work dir, but the shared verb recipes
//    (headless-goal-loop.ts · verify-stage.ts) asked `git rev-parse` for a linked worktree and reviewed a git diff — the live document
//    run ended at that refusal (missions af38405b · 8c3d1aab).
// C: a plain folder has no repo, no branch, no diff. What the maker made reaches the verifier only through elanous/handoff@1.
// Q: what do the two recipes do when the unit's context names a plain `workdir` and no `worktree`?
// A: this module — maker = the native body (`eln agent --json`, the contract's `elanous: native` door) drafts in the folder · the
//    changed documents are found by a sha256 folder snapshot (no git) · each gets an elan-artifact@1 envelope in the body's artifacts dir
//    · the maker hands them over with `writeHandoffManifest` · verify's gate = `receiveHandoff` (ready → review · changed / missing /
//    partial / none → rework) · verify's review = the native body reading the handed-over copies (read-only) and answering a JSON verdict.
//    A worktree in the context keeps the old code path untouched (code PR body).
// 세 얼굴: 관측 = evidence {workdir · document-drafts · handoff · envelopes} / 판단 근거 = receiveHandoff ⊕ the reviewer's verdict /
//          수복과 인계 = a refused handoff names its file and the unit exits rework (back to the maker).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parsePlainVerdict } from '../../../src/harness/review-adapter.js';
import { childNestEnv } from '../../../src/agent/nest-depth.js';
import { loadHeteroBodyContract, parseHandoffReference, writeHandoffManifest, type HandoffReference, type HeteroBodyContract } from '../../../src/kit/hetero-body/contract.js';
import { ONE_CALL_ENV } from '../../../src/session/program-chats.js';
import { receiveHandoff } from '../../../src/worker/child-work-graph.js';
import { parseChildHarnessTurn } from '../../../src/worker/child-harness-continue.js';
import { NO_WALL_NOTE, makeMakerRunFolder, writeWallHere } from '../../../src/agent/write-wall.js';
import { ACP_LLM_BACKENDS, parseAcpModelRef } from '../../../src/llm/acp-llm/backends.js';
import { getUserConfig } from '../../../src/user-config.js';
import { loadFreshCodexAuthState } from '../../../src/oauth/codex.js';
import { resolveFreshGrokCredential } from '../../../src/grok/credential.js';
import { debug } from '../../../src/debug/log.js';

export { parsePlainVerdict };

export type PlainContext = {
  graphId: string;
  runId: string;
  nodeId: string;
  input: Record<string, unknown>;
  outputs: Record<string, Record<string, unknown>>;
};

/** The native body's one turn: prompt in, reply out (cwd = the folder it may read/write). */
export type PlainTurn = { ok: boolean; reply: string; /** Said with the result and the failure. */ note?: string };
export type PlainBrain = (prompt: string, cwd: string) => Promise<PlainTurn>;

/** The body name the maker hands over as (contract doors: `elanous: native`). */
export const PLAIN_MAKER_BODY = 'elanous';
const DOC_FILE = /\.(?:md|mdx|txt|rst|adoc|csv)$/iu;

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** The unit's plain context: `context.workdir` without a `worktree` (prepare's or the input's). null = the code path. */
export function plainWorkdir(ctx: Pick<PlainContext, 'input' | 'outputs'>): string | null {
  const ctxIn = rec(ctx.input.context);
  if (str(ctx.outputs.prepare?.worktree) || str(ctx.input.worktree) || str(ctxIn.worktree)) return null;
  const dir = str(ctxIn.workdir);
  if (!dir) return null;
  if (!isAbsolute(dir)) throw new Error(`verb plain workdir must be absolute: ${dir}`);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`verb plain workdir is not a folder: ${dir}`);
  return dir;
}

/** Where the body's envelopes and handoffs go: context.artifacts, else the contract's env_out, else `<workdir>/artifacts` (the handback dir). */
export function plainArtifactsDir(c: HeteroBodyContract, ctx: Pick<PlainContext, 'input'>, workdir: string, env: NodeJS.ProcessEnv = process.env): string {
  return str(rec(ctx.input.context).artifacts) ?? str(env[c.handoff.envOut]) ?? join(workdir, 'artifacts');
}

/** sha256 of every file under `dir` — hidden entries, node_modules, symbolic links (no loop · nothing outside the folder) and the
 *  excluded dirs (artifacts) are skipped. No git. */
export function folderSnapshot(dir: string, exclude: readonly string[] = []): Map<string, string> {
  const out = new Map<string, string>();
  const skip = exclude.map((p) => resolve(p));
  const walk = (at: string) => {
    const names = readdirSync(at);
    for (const n of names) {
      if (n.startsWith('.') || n === 'node_modules') continue;
      const p = join(at, n);
      if (skip.some((s) => p === s || p.startsWith(`${s}${sep}`))) continue;
      const st = lstatSync(p);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) out.set(relative(dir, p), createHash('sha256').update(readFileSync(p)).digest('hex'));
    }
  };
  walk(dir);
  return out;
}

export function changedDocs(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string[] {
  return [...after].filter(([f, h]) => before.get(f) !== h && DOC_FILE.test(f)).map(([f]) => f).sort();
}

/** A path-unique envelope name with a bounded length: `doc-` ⊕ 16 hex of the sha256 of the whole relative path (a/report.md ≠
 *  b/report.md · a deep or long path never grows the file name) — the document's own name stays in the envelope's title. */
const slug = (file: string) => `doc-${createHash('sha256').update(file).digest('hex').slice(0, 16)}`;

/** One elan-artifact@1 envelope per drafted document: the document is copied into the artifacts dir (unless it is already there). */
export function writeDocEnvelopes(input: { workdir: string; artifactsDir: string; docs: readonly string[]; graphId: string; nodeId: string }): string[] {
  // Validate the complete list before creating any envelope or copying any document.
  // A relative spelling alone is not sufficient: any component can be a symlink.
  for (const doc of input.docs) {
    const components = doc.split(/[\\/]/u);
    if (!doc || isAbsolute(doc) || components.some((part) => !part || part === '.' || part === '..')) {
      throw new Error(`invalid document path: ${doc}`);
    }
    let source = input.workdir;
    let target = input.artifactsDir;
    for (const part of components) {
      source = join(source, part);
      target = join(target, part);
      if (lstatSync(source).isSymbolicLink()) throw new Error(`symbolic link in document path: ${doc}`);
      try {
        if (lstatSync(target).isSymbolicLink()) throw new Error(`symbolic link in artifact path: ${doc}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    if (!lstatSync(source).isFile()) throw new Error(`document is not a file: ${doc}`);
  }
  mkdirSync(input.artifactsDir, { recursive: true });
  const ids: string[] = [];
  for (const doc of input.docs) {
    const from = join(input.workdir, doc);
    const insideArtifacts = !relative(input.artifactsDir, from).startsWith('..');
    const rel = insideArtifacts ? relative(input.artifactsDir, from) : doc;
    if (!insideArtifacts) { mkdirSync(dirname(join(input.artifactsDir, rel)), { recursive: true }); copyFileSync(from, join(input.artifactsDir, rel)); }
    const id = `${input.graphId.replace(/[^a-z0-9_-]/gu, '-')}.${slug(doc)}`;
    writeFileSync(join(input.artifactsDir, `${id}.artifact.json`), `${JSON.stringify({
      apiVersion: 'elanous/elan-artifact@1', id, kind: 'doc', title: basename(doc), path: rel,
      producedBy: { elan: input.graphId, template: `${input.graphId}@1`, role: input.nodeId }, version: 1,
      facts: { bytes: statSync(from).size },
    }, null, 2)}\n`);
    ids.push(id);
  }
  return ids;
}

// WORKGRAPH-ENVELOPE-PART-CONTRACT (12-08 customer-a rehearsal: the research body wrote good notes but only its generic envelope
// `verb-make-doc.doc-*` with facts {bytes}; the department contract asked for `research.notes` with company_name · source_count, so
// the reviewer sent it back three times and the department failed). The organ appends one contract line to every part's goal
// (kit/elan-organ/live.ts partContract): «deliver: elan-artifact@1 envelope(s) <id> (facts: a, b) · <id2> — optional — each
// artifact file …». The maker now writes each contract part as <id>.md ending with one facts line, and hands over an envelope with
// that id and those facts (read from the document itself). verify's gate checks the handed-over contract envelopes and names the
// exact missing part or fact. No contract line = the generic envelopes only (unchanged).
export type DeliverPart = { readonly id: string; readonly facts: readonly string[]; readonly optional: boolean };
const DELIVER = /deliver: elan-artifact@1 envelope\(s\) (.+?) — each artifact file/u;
const FACTS_LINE = /<!--\s*elan-facts\s+(\{[\s\S]*?\})\s*-->/u;

/** The department contract in a goal (empty = no contract line). */
export function parseDeliverContract(text: string): DeliverPart[] {
  const m = DELIVER.exec(text);
  if (!m) return [];
  const parts: DeliverPart[] = [];
  for (const raw of m[1]!.split(' · ')) {
    const optional = /\s—\s*optional\s*$/u.test(raw);
    const seg = raw.replace(/\s—\s*optional\s*$/u, '').trim();
    const fm = /^([A-Za-z0-9_.-]+)(?:\s+\(facts:\s*([^)]*)\))?$/u.exec(seg);
    if (!fm) continue;
    parts.push({ id: fm[1]!, facts: fm[2] ? fm[2].split(',').map((f) => f.trim()).filter(Boolean) : [], optional });
  }
  return parts;
}

/** The facts a document states about itself: its last `<!-- elan-facts {json} -->` line (null = none or not JSON). */
export function readDocFacts(text: string): Record<string, unknown> | null {
  const all = [...text.matchAll(new RegExp(FACTS_LINE.source, 'gu'))];
  const last = all.at(-1)?.[1];
  if (!last) return null;
  try { const j = JSON.parse(last) as unknown; return j && typeof j === 'object' && !Array.isArray(j) ? j as Record<string, unknown> : null; } catch { return null; }
}

/** The document that carries a part: `<id>.md` (or another doc extension) · else the only document when the contract has one required part. */
export function docForPart(part: DeliverPart, docs: readonly string[], required: number): string | null {
  const named = docs.find((d) => basename(d).replace(/\.[^.]+$/u, '') === part.id);
  if (named) return named;
  return !part.optional && required === 1 && docs.length === 1 ? docs[0]! : null;
}

/** One envelope per contract part found, id = the part id, facts = the declared facts the document states (bytes always). */
export function writeContractEnvelopes(input: { workdir: string; artifactsDir: string; docs: readonly string[]; parts: readonly DeliverPart[]; graphId: string; nodeId: string }): string[] {
  mkdirSync(input.artifactsDir, { recursive: true });
  const required = input.parts.filter((p) => !p.optional).length;
  const files: string[] = [];
  for (const part of input.parts) {
    const doc = docForPart(part, input.docs, required);
    if (!doc) continue;
    const from = join(input.workdir, doc);
    const stated = readDocFacts(readFileSync(from, 'utf8')) ?? {};
    const facts: Record<string, unknown> = { bytes: statSync(from).size };
    for (const f of part.facts) if (Object.hasOwn(stated, f)) facts[f] = stated[f];
    const name = `${part.id}.artifact.json`;
    writeFileSync(join(input.artifactsDir, name), `${JSON.stringify({
      apiVersion: 'elanous/elan-artifact@1', id: part.id, kind: 'doc', title: basename(doc), path: doc,
      producedBy: { elan: input.graphId, template: `${input.graphId}@1`, role: input.nodeId }, version: 1, facts,
    }, null, 2)}\n`);
    files.push(name);
  }
  return files;
}

/** What the handed-over contract envelopes still lack (empty = the contract is met). */
export function contractGaps(parts: readonly DeliverPart[], read: (file: string) => string | null): string[] {
  const gaps: string[] = [];
  for (const part of parts) {
    if (part.optional) continue;
    const raw = read(`${part.id}.artifact.json`);
    if (raw === null) { gaps.push(`contract part ${part.id}: no ${part.id}.md handed over — write the deliverable as ${part.id}.md`); continue; }
    let facts: Record<string, unknown> = {};
    try { facts = (JSON.parse(raw) as { facts?: Record<string, unknown> }).facts ?? {}; } catch { gaps.push(`contract part ${part.id}: its envelope is not JSON`); continue; }
    const missing = part.facts.filter((f) => !Object.hasOwn(facts, f) || facts[f] === null || facts[f] === '');
    if (missing.length) gaps.push(`contract part ${part.id}: facts missing ${missing.join(', ')} — end ${part.id}.md with one line <!-- elan-facts {${missing.map((f) => `"${f}": …`).join(', ')}} --> holding values read from the document`);
  }
  return gaps;
}

function contractLines(parts: readonly DeliverPart[]): string[] {
  if (!parts.length) return [];
  return ['', '## Deliverables (department contract)',
    ...parts.map((p) => `- ${p.id}.md${p.optional ? ' (optional)' : ''}${p.facts.length ? ` — end it with one line <!-- elan-facts {${p.facts.map((f) => `"${f}": <value read from this document>`).join(', ')}} -->` : ''}`),
    'Numbers in the facts line are JSON numbers; text is a JSON string. Use only values the document itself states.'];
}

const MAKE_LINES = [
  'Work in the current folder. It is a plain folder, not a git repository: do not run git, do not commit, do not open a pull request.',
  'Write the deliverable as Markdown file(s) in this folder and finish when they meet the request.',
];

function mustFixOf(ctx: Pick<PlainContext, 'outputs'>): string[] {
  for (const node of ['review', 'gate']) {
    const v = ctx.outputs[node]?.['must-fix'];
    if (Array.isArray(v) && v.length) return v.map(String);
  }
  return [];
}

/** The maker's prompt: the goal (with its prior), the latest verifier must-fix list on a rework, and the plain-folder rules. */
export function plainMakePrompt(feature: string, ctx: Pick<PlainContext, 'outputs'>): string {
  const fix = mustFixOf(ctx);
  return [feature, ...contractLines(parseDeliverContract(feature)), ...(fix.length ? ['', '## Must fix (from the verifier)', ...fix.map((f) => `- ${f}`)] : []), '', ...MAKE_LINES].join('\n');
}

/**
 * The plain maker: the brain drafts in the folder · the changed documents get envelopes · they are handed over (handoff@1 under the
 * artifacts dir, node = this node). No document → failed for make-doc (same rule as the code path) · a refused handoff → failed.
 */
/** The documents an earlier draft of this unit handed over (a rework keeps them — the handoff is always the whole deliverable). */
function priorDrafts(ctx: Pick<PlainContext, 'outputs'>): string[] {
  const out = new Set<string>();
  for (const o of Object.values(ctx.outputs)) {
    const d = rec(o?.evidence)['document-drafts'];
    if (Array.isArray(d)) for (const f of d) if (typeof f === 'string') out.add(f);
  }
  return [...out];
}

// Natural-language paths are not a security boundary; this early check only rejects explicit
// escapes. The native child still runs under an OS-enforced write boundary.
function rejectExplicitOutsidePaths(text: string, workdir: string): void {
  const root = realpathSync(workdir);
  const paths = /(?:^|[\s`'"(\[=])((?:\.\.[\\/]|\/(?!\/))[^\s`'"<>|,;:!?()\[\]{}]*)/gmu;
  for (const match of text.matchAll(paths)) {
    const candidate = match[1]!;
    const after = text.slice(match.index! + match[0].length);
    const before = text.slice(0, match.index! + match[0].length - candidate.length);
    const hasWriteTarget = /(?:\b(?:to|into|at)\s*|(?:출력|저장)\s*[:=]?\s*)[\s`'"(\[=]*$/iu.test(before);
    if (!hasWriteTarget) {
      if (/^\s*(?:엔드포인트|endpoints?\b)/iu.test(after)) continue;
      // Keep the route-shaped `/api/users` exception below, but do not let a missing
      // absolute file named by a read/inspection request pass merely because its
      // parent does not exist. The maker has not started yet, so this is the last
      // place where the request can fail closed.
      if (candidate.startsWith('/') && !/\.[a-z0-9]{1,10}$/iu.test(candidate) && !existsSync(candidate) && (dirname(candidate) === '/' || !existsSync(dirname(candidate)))) {
        if (/\b(?:read|inspect|open|load|look\s+at|cat|查看|读取|읽|열어|확인)\b/iu.test(before)) {
          throw new Error(`requested path outside workdir: ${candidate}`);
        }
        continue;
      }
    }
    const path = resolve(root, candidate);
    const rel = relative(root, path);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error(`requested path outside workdir: ${candidate}`);
    }
  }
}

export async function plainDraft(ctx: PlainContext, feature: string, deps: { brain: PlainBrain; contract?: HeteroBodyContract; env?: NodeJS.ProcessEnv }): Promise<Record<string, unknown>> {
  const c = deps.contract ?? loadHeteroBodyContract();
  const workdir = plainWorkdir(ctx)!;
  const artifactsDir = plainArtifactsDir(c, ctx, workdir, deps.env);
  rejectExplicitOutsidePaths(feature, workdir);
  for (const fix of mustFixOf(ctx)) rejectExplicitOutsidePaths(fix, workdir);
  // Reject malformed prior document paths before starting the maker, not just at publication.
  for (const doc of priorDrafts(ctx)) {
    if (isAbsolute(doc) || doc.split(/[\\/]/u).some((part) => !part || part === '.' || part === '..')) {
      throw new Error(`invalid document path: ${doc}`);
    }
  }
  const before = folderSnapshot(workdir, [artifactsDir]);
  // DOC-BODY-REWORK-DRAFT (12-06 lecture-prep codex run: the notice Elan failed 6× «the maker wrote no document» — on a rework the
  // brain fixed the file it had handed over, which sits in the artifacts dir, and the work-folder snapshot saw nothing): the
  // artifacts dir is watched too (its handoff dir and envelopes aside); a document changed there is brought back into the work folder
  const handoffTop = join(artifactsDir, c.handoff.dir.split('/')[0]!);
  let artifactsExisted = true;
  try { lstatSync(artifactsDir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    artifactsExisted = false;
  }
  const artBefore = artifactsExisted ? folderSnapshot(artifactsDir, [handoffTop]) : new Map<string, string>();
  const turn = await deps.brain(plainMakePrompt(feature, ctx), workdir);
  // Absence is expected only when the maker has not created this optional folder.
  let artifactsExistAfter = true;
  try { lstatSync(artifactsDir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || artifactsExisted) throw error;
    artifactsExistAfter = false;
  }
  const artAfter = artifactsExistAfter ? folderSnapshot(artifactsDir, [handoffTop]) : new Map<string, string>();
  const fromArtifacts = changedDocs(artBefore, artAfter);
  for (const f of fromArtifacts) {
    const to = join(workdir, f);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(artifactsDir, f), to);
  }
  const after = folderSnapshot(workdir, [artifactsDir]);
  // a rework that touches one of several documents still hands over all of them (the prior drafts that are still in the folder)
  const docs = [...new Set([...changedDocs(before, after), ...fromArtifacts.filter((f) => after.has(f)), ...priorDrafts(ctx).filter((f) => after.has(f))])].sort();
  const base = { workdir, 'document-drafts': docs, 'terminal-status': turn.ok ? 'done' : 'failed', ...(turn.note ? { 'write-wall': turn.note } : {}) };
  const said = turn.note ? `${turn.reply}\n\n(${turn.note})` : turn.reply;
  if (!turn.ok || docs.length === 0) {
    const reason = turn.ok ? 'the maker wrote no document' : `maker turn failed: ${said || 'no reply'}`;
    return { outcome: 'failed', reason, result: said, evidence: { ...base, reason, handoff: null } };
  }
  const sourceDir = mkdtempSync(join(tmpdir(), 'plain-draft-'));
  try {
    const provenance = { docs, graphId: ctx.graphId, nodeId: ctx.nodeId };
    const envelopes = writeDocEnvelopes({ ...provenance, workdir, artifactsDir: sourceDir });
    const parts = parseDeliverContract(feature);
    for (const d of docs) { const to = join(sourceDir, d); if (!existsSync(to)) { mkdirSync(dirname(to), { recursive: true }); copyFileSync(join(workdir, d), to); } }
    const contractFiles = writeContractEnvelopes({ ...provenance, parts, workdir, artifactsDir: sourceDir });
    mkdirSync(artifactsDir, { recursive: true });
    // Each invocation of the make-doc unit has a distinct run ID, including visits after rework.
    const invocation = createHash('sha256').update(ctx.runId).digest('hex');
    const h = writeHandoffManifest(c, { artifactsDir, node: `${ctx.nodeId}-${invocation}`, body: PLAIN_MAKER_BODY, sourceDir, files: [...docs, ...contractFiles] });
    if (!h.ok) return { outcome: 'failed', reason: h.refusals.join('; '), result: h.refusals.join('; '), evidence: { ...base, envelopes, handoff: null } };
    writeDocEnvelopes({ ...provenance, workdir: sourceDir, artifactsDir });
    writeContractEnvelopes({ ...provenance, parts, workdir: sourceDir, artifactsDir });
    return { outcome: 'done', result: said, evidence: { ...base, envelopes, 'contract-envelopes': contractFiles, handoff: h.manifestPath,
      handoff_ref: { artifactsDir, manifestPath: h.manifestPath, manifestSha256: h.manifestSha256 } satisfies HandoffReference } };
  } finally {
    rmSync(sourceDir, { recursive: true, force: true });
  }
}

/** The handoff verify receives: a rework's own handoff (latest) wins over the maker's (`context.handoff_in` · bound by the work graph). */
export function plainHandoffIn(ctx: Pick<PlainContext, 'input' | 'outputs'>): string | null {
  return str(rec(ctx.outputs['rework-loop']?.evidence).handoff) ?? str(rec(ctx.input.context).handoff_in);
}

/** verify gate in a plain folder: receiveHandoff → ready = pass · none / changed / missing / partial = rework (back to the maker). */
export function plainGate(ctx: Pick<PlainContext, 'input' | 'outputs'>, contract?: HeteroBodyContract): Record<string, unknown> {
  const c = contract ?? loadHeteroBodyContract();
  const manifest = plainHandoffIn(ctx);
  if (!manifest) {
    const line = 'no handoff: the maker handed nothing over (elanous/handoff@1)';
    return { outcome: c.salvage.partialOutcome, passed: false, 'gate-log': line, 'must-fix': [line], handoff: null };
  }
  const r = checkPlainHandoff(c, ctx, manifest);
  if (r.verified) {
    const intent = str(ctx.outputs.prepare?.['review-intent']) ?? str(ctx.input.ask) ?? '';
    const gaps = contractGaps(parseDeliverContract(intent), (f) => {
      if (!r.verified!.manifest.files.some((x) => x.path === f)) return null;
      const b = r.verified!.readFile(f);
      return b === null || b === undefined ? null : b.toString();
    });
    // a contract gap is a defect of this draft (like a failed review): fail → the repair loop gets the exact gaps as must-fix
    if (gaps.length) return { outcome: 'fail', passed: false, 'gate-log': `handoff ready but the contract is not met: ${gaps.join('; ')}`, 'must-fix': gaps, handoff: manifest };
    return { outcome: 'pass', passed: true, 'gate-log': `handoff ready ${manifest}`, handoff: manifest };
  }
  return { outcome: r.outcome, passed: false, 'gate-log': `handoff ${r.outcome}: ${r.reasons.join('; ')}`, 'must-fix': r.reasons, handoff: manifest };
}

function checkPlainHandoff(c: HeteroBodyContract, ctx: Pick<PlainContext, 'input' | 'outputs'>, manifest: string) {
  const rework = rec(ctx.outputs['rework-loop']?.evidence);
  const ref = parseHandoffReference(str(rework.handoff) ? rework.handoff_ref : rec(ctx.input.context).handoff_ref);
  if (ref?.manifestPath !== manifest) return { outcome: c.salvage.partialOutcome, reasons: ['handoff lacks matching publication metadata'], verified: null };
  // the reference must point into this run's own artifacts root — a self-consistent path + digest from elsewhere is not a publication
  // (the reference itself is the runner's binding of the maker node's output in this run — run-state, not free input)
  const workdir = plainWorkdir(ctx);
  if (!workdir) return { outcome: c.salvage.partialOutcome, reasons: ['no workdir: the handoff cannot be matched to this run'], verified: null };
  if (resolve(ref.artifactsDir) !== resolve(plainArtifactsDir(c, ctx, workdir))) {
    return { outcome: c.salvage.partialOutcome, reasons: [`handoff is outside this run's artifacts folder: ${ref.artifactsDir}`], verified: null };
  }
  return receiveHandoff(c, ref);
}

/** The reviewer's prompt: read-only, the ask, the handed-over files (paths under its cwd), one JSON line back. */
export function plainReviewPrompt(intent: string, files: readonly string[]): string {
  return [
    'You are the verifier. Read-only: do not edit, create or delete any file.',
    'The maker handed over the files below (paths relative to the current folder) for this request:',
    '', intent, '',
    ...files.map((f) => `- ${f}`), '',
    'Judge whether the files meet the request. Answer with exactly one JSON line as your last line:',
    '{"verdict":"pass"|"fail","must-fix":["<what to fix>"],"summary":"<one line>"}',
  ].join('\n');
}

/** verify review in a plain folder: the brain reads the handed-over copies (re-checked first) and answers a verdict. */
export async function plainReview(ctx: Pick<PlainContext, 'input' | 'outputs'>, intent: string, deps: { brain: PlainBrain; contract?: HeteroBodyContract }): Promise<Record<string, unknown>> {
  const c = deps.contract ?? loadHeteroBodyContract();
  const manifest = plainHandoffIn(ctx);
  const checked = manifest ? checkPlainHandoff(c, ctx, manifest) : null;
  const verified = checked?.verified;
  if (!verified) {
    const reasons = checked?.reasons ?? ['no handoff: the maker handed nothing over (elanous/handoff@1)'];
    return { outcome: 'fail', verdict: 'fail', reviewed: true, 'must-fix': reasons, 'review-summary': reasons.join('; ') };
  }
  const root = mkdtempSync(join(tmpdir(), 'plain-review-'));
  const files = verified.manifest.files.map((f) => f.path);
  let turn: Awaited<ReturnType<PlainBrain>>;
  try {
    for (const file of files) {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, verified.readFile(file)!);
    }
    turn = await deps.brain(plainReviewPrompt(intent, files), root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const v = turn.ok ? parsePlainVerdict(turn.reply) : null;
  if (!v) return { outcome: 'needs-human', verdict: 'needs-human', reviewed: false, 'failure-reason': turn.ok ? 'no verdict line' : 'reviewer turn failed',
    'must-fix': [], 'review-summary': turn.reply.slice(-400) };
  const outcome = v.verdict === 'pass' && v.mustFix.length === 0 ? 'pass' : v.verdict === 'needs-human' ? 'needs-human' : 'fail';
  return { outcome, verdict: v.verdict, reviewed: true, 'must-fix': v.mustFix, 'review-summary': v.summary };
}

function agentArgv(prompt: string): string[] {
  // On Windows `eln` is a .cmd file, which cannot be started without a shell (EINVAL) — and what a person asked for never goes through a shell.
  const onPath = process.platform === 'win32' ? null : Bun.which('eln', { PATH: process.env.PATH });
  return onPath ? [onPath, 'agent', '--json', prompt] : [process.execPath, resolve(import.meta.dir, '../../../bin/elanous.mjs'), 'agent', '--json', prompt];
}

/** A program that ends on an error prints the code around it first; a person reads the line that says what happened. The whole print goes to the log. */
export function spokenError(err: string): string {
  if (!/^\s*\d+ \|/u.test(err)) return err.trim();
  debug.log('verb.plain-turn', 'ended-on-an-error', { print: err.slice(0, 4000) }, { level: 'warn' });
  return err.split('\n').find((line) => /^\s*(?:error|[A-Z]\w*Error|E[A-Z]{2,}): \S/u.test(line))?.trim().replace(/^error: /u, '') ?? err.trim();
}

/** One turn of `eln agent`. The nest depth rides the child env: a body inside a body stops at the nest cap (the contract boundary — no self-call loop). */
function agentTurn(argv: readonly string[], cwd: string, env: Readonly<Record<string, string>> = {}): Promise<PlainTurn> {
  return new Promise((done) => {
    const child = spawn(argv[0]!, argv.slice(1), { cwd, env: { ...process.env, ...childNestEnv(), [ONE_CALL_ENV]: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.on('data', (b: Buffer) => { out += b.toString(); });
    child.stderr.on('data', (b: Buffer) => { err += b.toString(); });
    child.on('error', (e) => done({ ok: false, reply: e.message }));
    child.on('close', (code) => { const t = parseChildHarnessTurn(out, code); done({ ok: code === 0, reply: t.reply || spokenError(err) || `agent exited ${code}` }); });
  });
}

/** The native review door, used with the verifier's disposable copy. */
export const nativeBrain: PlainBrain = (prompt, cwd) => agentTurn(agentArgv(prompt), cwd);

/** The chosen AI is a separate program (claude · agy): it renews its own sign-in in a home that also holds its settings and hooks. That home never opens. */
export function outsideProgramChosen(): string | null {
  const config = getUserConfig();
  const ref = parseAcpModelRef(config.llm.model);
  // `acp:claude` is itself the outside-program choice; its model is optional.
  const backend = config.llm.provider === 'acp:claude' ? 'claude' : ref?.backend;
  return backend ? `${ACP_LLM_BACKENDS[backend].product} is a separate program that keeps its own sign-in` : null;
}

/** Inside the boundary a sign-in cannot be renewed (the new one could not be saved), so the parent does it before the start. */
async function renewSignInFirst(): Promise<void> {
  const chosen = getUserConfig().llm.provider;
  try {
    if (chosen === 'openai-codex' || chosen === 'auto') await loadFreshCodexAuthState();
  } catch (error) { debug.log('verb.maker-wall', 'renew-first-failed', { provider: 'openai-codex', error: String(error) }, { level: 'warn' }); }
  try {
    if (chosen === 'grok' || chosen === 'auto') resolveFreshGrokCredential();
  } catch (error) { debug.log('verb.maker-wall', 'renew-first-failed', { provider: 'grok', error: String(error) }, { level: 'warn' }); } // the maker says it itself
}

/** The native maker: it may write the work folder and one folder of this run (its chat, its temporary files), nothing else. */
export function makeConfinedNativeBrain(deps: { wall: typeof writeWallHere; outside: typeof outsideProgramChosen }): PlainBrain {
 return async (prompt, cwd) => {
  // Constrain the complete agent process tree, not only the eventual publication step.
  const wall = deps.wall();
  const outside = deps.outside();
  const why = outside ?? ('missing' in wall ? wall.missing : null);
  if (outside || ('missing' in wall && wall.missing === 'this system has none')) {
    const note = `${NO_WALL_NOTE}: ${why}`;
    debug.log('verb.maker-wall', 'without', { why }, { level: 'warn' });
    return { ...await nativeBrain(prompt, cwd), note };
  }
  if ('missing' in wall) {
    const note = `${NO_WALL_NOTE}: ${wall.missing}`;
    debug.log('verb.maker-wall', 'refused', { why: wall.missing }, { level: 'warn' });
    return { ok: false, reply: 'maker refused before start: no write wall', note };
  }
  await renewSignInFirst();
  const root = realpathSync(cwd), own = makeMakerRunFolder();
  try { return await agentTurn(wall.wrap(agentArgv(prompt), [root, own.root]), root, own.env); } finally { own.end(); }
 };
}
export const confinedNativeBrain = makeConfinedNativeBrain({ wall: writeWallHere, outside: outsideProgramChosen });
