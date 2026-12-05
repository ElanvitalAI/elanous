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
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { childNestEnv } from '../../../src/agent/nest-depth.js';
import { loadHeteroBodyContract, writeHandoffManifest, type HeteroBodyContract } from '../../../src/kit/hetero-body/contract.js';
import { receiveHandoff } from '../../../src/worker/child-work-graph.js';
import { parseChildHarnessTurn } from '../../../src/worker/child-harness-continue.js';

export type PlainContext = {
  graphId: string;
  runId: string;
  nodeId: string;
  input: Record<string, unknown>;
  outputs: Record<string, Record<string, unknown>>;
};

/** The native body's one turn: prompt in, reply out (cwd = the folder it may read/write). */
export type PlainBrain = (prompt: string, cwd: string) => Promise<{ ok: boolean; reply: string }>;

/** The body name the maker hands over as (contract doors: `elanous: native`). */
export const PLAIN_MAKER_BODY = 'elanous';
const DOC_FILE = /\.(?:md|mdx|txt|rst|adoc)$/iu;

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

/** sha256 of every file under `dir` — hidden entries, node_modules and the excluded dirs (artifacts) are skipped. No git. */
export function folderSnapshot(dir: string, exclude: readonly string[] = []): Map<string, string> {
  const out = new Map<string, string>();
  const skip = exclude.map((p) => resolve(p));
  const walk = (at: string) => {
    let names: string[];
    try { names = readdirSync(at); } catch { return; }
    for (const n of names) {
      if (n.startsWith('.') || n === 'node_modules') continue;
      const p = join(at, n);
      if (skip.some((s) => p === s || p.startsWith(`${s}${sep}`))) continue;
      let st;
      try { st = statSync(p); } catch { continue; }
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

const slug = (file: string) => {
  const s = basename(file).replace(/\.[^.]+$/u, '').toLowerCase().replace(/[^a-z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '');
  return /^[a-z]/u.test(s) ? s : `doc-${s || 'draft'}`;
};

/** One elan-artifact@1 envelope per drafted document: the document is copied into the artifacts dir (unless it is already there). */
export function writeDocEnvelopes(input: { workdir: string; artifactsDir: string; docs: readonly string[]; graphId: string; nodeId: string }): string[] {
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
  return [feature, ...(fix.length ? ['', '## Must fix (from the verifier)', ...fix.map((f) => `- ${f}`)] : []), '', ...MAKE_LINES].join('\n');
}

/**
 * The plain maker: the brain drafts in the folder · the changed documents get envelopes · they are handed over (handoff@1 under the
 * artifacts dir, node = this node). No document → failed for make-doc (same rule as the code path) · a refused handoff → failed.
 */
export async function plainDraft(ctx: PlainContext, feature: string, deps: { brain: PlainBrain; contract?: HeteroBodyContract; env?: NodeJS.ProcessEnv }): Promise<Record<string, unknown>> {
  const c = deps.contract ?? loadHeteroBodyContract();
  const workdir = plainWorkdir(ctx)!;
  const artifactsDir = plainArtifactsDir(c, ctx, workdir, deps.env);
  const before = folderSnapshot(workdir, [artifactsDir]);
  const turn = await deps.brain(plainMakePrompt(feature, ctx), workdir);
  const docs = changedDocs(before, folderSnapshot(workdir, [artifactsDir]));
  const base = { workdir, 'document-drafts': docs, 'terminal-status': turn.ok ? 'done' : 'failed' };
  if (!turn.ok || docs.length === 0) {
    return { outcome: 'failed', result: turn.reply || 'the maker wrote no document', evidence: { ...base, handoff: null } };
  }
  const envelopes = writeDocEnvelopes({ workdir, artifactsDir, docs, graphId: ctx.graphId, nodeId: ctx.nodeId });
  const h = writeHandoffManifest(c, { artifactsDir, node: ctx.nodeId, body: PLAIN_MAKER_BODY, sourceDir: workdir, files: docs });
  if (!h.ok) return { outcome: 'failed', result: h.refusals.join('; '), evidence: { ...base, envelopes, handoff: null } };
  return { outcome: 'done', result: turn.reply, evidence: { ...base, envelopes, handoff: h.manifestPath } };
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
  const r = receiveHandoff(c, manifest);
  if (r.outcome === 'ready') return { outcome: 'pass', passed: true, 'gate-log': `handoff ready ${manifest}`, handoff: manifest, root: r.root };
  return { outcome: r.outcome, passed: false, 'gate-log': `handoff ${r.outcome}: ${r.reasons.join('; ')}`, 'must-fix': r.reasons, handoff: manifest };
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

/** The last JSON object in the reply carrying a verdict. */
export function parsePlainVerdict(reply: string): { verdict: string; mustFix: string[]; summary: string } | null {
  const found = reply.match(/\{[^{}]*"verdict"[^{}]*\}/gu);
  for (const raw of (found ?? []).reverse()) {
    try {
      const j = JSON.parse(raw) as Record<string, unknown>;
      if (typeof j.verdict !== 'string') continue;
      const fix = Array.isArray(j['must-fix']) ? j['must-fix'].map(String) : [];
      return { verdict: j.verdict, mustFix: fix, summary: typeof j.summary === 'string' ? j.summary : '' };
    } catch { /* next */ }
  }
  return null;
}

/** verify review in a plain folder: the brain reads the handed-over copies (re-checked first) and answers a verdict. */
export async function plainReview(ctx: Pick<PlainContext, 'input' | 'outputs'>, intent: string, deps: { brain: PlainBrain; contract?: HeteroBodyContract }): Promise<Record<string, unknown>> {
  const c = deps.contract ?? loadHeteroBodyContract();
  const gate = plainGate(ctx, c);
  if (gate.outcome !== 'pass') {
    return { outcome: 'fail', verdict: 'fail', reviewed: true, 'must-fix': gate['must-fix'] ?? [], 'review-summary': String(gate['gate-log']) };
  }
  const root = String(gate.root);
  const manifest = JSON.parse(readFileSync(String(gate.handoff), 'utf8')) as { files: { path: string }[] };
  const turn = await deps.brain(plainReviewPrompt(intent, manifest.files.map((f) => f.path)), root);
  const v = turn.ok ? parsePlainVerdict(turn.reply) : null;
  if (!v) return { outcome: 'needs-human', verdict: 'needs-human', reviewed: false, 'failure-reason': turn.ok ? 'no verdict line' : 'reviewer turn failed',
    'must-fix': [], 'review-summary': turn.reply.slice(-400) };
  const outcome = v.verdict === 'pass' && v.mustFix.length === 0 ? 'pass' : v.verdict === 'needs-human' ? 'needs-human' : 'fail';
  return { outcome, verdict: v.verdict, reviewed: true, 'must-fix': v.mustFix, 'review-summary': v.summary };
}

/** The native door: `eln agent --json <prompt>` in `cwd` — `eln` on PATH is the body's contract eln, else this tree's bin. */
export const nativeBrain: PlainBrain = (prompt, cwd) => new Promise((done) => {
  const onPath = Bun.which('eln');
  const argv = onPath ? [onPath, 'agent', '--json', prompt] : [process.execPath, resolve(import.meta.dir, '../../../bin/elanous.mjs'), 'agent', '--json', prompt];
  // the nest depth rides the child env: a body inside a body stops at the nest cap (the contract boundary — no self-call loop)
  const child = spawn(argv[0]!, argv.slice(1), { cwd, env: { ...process.env, ...childNestEnv() }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (b: Buffer) => { out += b.toString(); });
  child.stderr.on('data', () => { /* the reply is on stdout */ });
  child.on('error', (e) => done({ ok: false, reply: e.message }));
  child.on('close', (code) => { const t = parseChildHarnessTurn(out, code); done({ ok: code === 0, reply: t.reply }); });
});
