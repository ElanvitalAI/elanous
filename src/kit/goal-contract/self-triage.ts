// kit/goal-contract · PRE-PR-SELF-TRIAGE (GOAL-CONTRACT §4.2 self-triage) — before the PR opens, the implementation reads its own diff
// and predicts what the review will say, then compares that to the goal contract:
//   predicted edge outside the contract → appended to `edges` (planned scene · status new) — the reviewer finds it already listed
//   predicted security-4 path (a security_patterns hit) → `security-post`: named for the post-land security window, never sent back
//     (REVIEW-TRIAGE-AT-HAND-DOOR · 대표 12-07 21:5x «보안 4종 = 사전 관문 아님» · 12-14 18:5x «보안은 사후» — this was a pre-PR security gate)
//   nothing outside → ready
// 세 얼굴:
//   관측 = one receipt-ledger row per triage (kind from policy · {goal, pr?, outcome, predicted, newEdges, newCore}) ⊕ the PR body section
//   판단 근거 = graphs/policies/goal-contract.yaml `edge_catalogue` (the same catalogue the lint suggests from) ⊕ `self_triage`
//   수복과 인계 = the goal document's `## CONTRACT` is rewritten with the appended edges (append-only) · a predicted core is named
//                 in the PR body and the receipt row so the implementer (or the next round) closes it before review
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parse, parseDocument } from 'yaml';
import { contractFromDocument, type GoalContract } from './index.js';

const ROOT = resolve(import.meta.dir, '../../..');
type Security4 = GoalContract['core'][number]['security4'];

export interface SelfTriagePolicy {
  readonly defaultDevice: string;
  readonly edgeCatalogue: Readonly<Record<string, { readonly match: string; readonly cases: Readonly<Record<string, string>> }>>;
  readonly receiptKind: string;
  readonly edgeSceneInfix: string;
  readonly securityPatterns: Readonly<Partial<Record<Exclude<Security4, 'none'>, string>>>;
  /** The class of a predicted security-4 hit (goal-contract.yaml self_triage.security_class) — post-land, never `core`. */
  readonly securityClass: 'security-post';
}

/** One finding the review is expected to raise. key = `<catalogue group>/<case>` (edge) or `security4/<class>` (security-post). */
export interface PredictedFinding {
  readonly class: 'edge' | 'core' | 'security-post';
  readonly key: string;
  readonly text: string;
  /** The first diff line that triggered the prediction (observation only). */
  readonly evidence: string;
}

export interface SelfTriageResult {
  readonly goal?: string;
  /** no-contract = predictions recorded, nothing to append to (the goal carries no parseable contract). */
  readonly outcome: 'ready' | 'amend' | 'implement' | 'no-contract';
  readonly predicted: readonly PredictedFinding[];
  readonly inContract: readonly PredictedFinding[];
  readonly newEdges: readonly PredictedFinding[];
  readonly newCore: readonly PredictedFinding[];
  /** Security-4 paths the diff touches — the post-land security window scores them (never a pre-land fix). */
  readonly postLand: readonly PredictedFinding[];
  /** The contract with the new edges appended (absent when nothing was appended or there was no contract). */
  readonly amended?: GoalContract;
}

export function loadSelfTriagePolicy(path = join(ROOT, 'graphs/policies/goal-contract.yaml')): SelfTriagePolicy {
  const raw = parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  const st = (raw.self_triage ?? {}) as Record<string, unknown>;
  if (typeof st.receipt_kind !== 'string' || typeof st.edge_scene_infix !== 'string' || !st.security_patterns || typeof st.security_patterns !== 'object') {
    throw new Error(`goal-contract policy ${path}: self_triage needs receipt_kind · edge_scene_infix · security_patterns`);
  }
  // 대표 12-07 21:5x · 12-14 18:5x: a predicted security-4 hit is post-land — a policy that makes it a core (a pre-PR gate) is refused.
  if (st.security_class !== 'security-post') throw new Error(`goal-contract policy ${path}: self_triage.security_class must be security-post (security-4 is post-land)`);
  return {
    defaultDevice: String(raw.default_device ?? 'supervisors'),
    edgeCatalogue: (raw.edge_catalogue ?? {}) as SelfTriagePolicy['edgeCatalogue'],
    receiptKind: st.receipt_kind,
    edgeSceneInfix: st.edge_scene_infix,
    securityPatterns: st.security_patterns as SelfTriagePolicy['securityPatterns'],
    securityClass: st.security_class,
  };
}

/** The text a reviewer reads in a unified diff: added lines and the changed paths (removed lines are not new behaviour). */
export function diffSurface(diff: string): string[] {
  return diff.split('\n').flatMap((line) => {
    // every changed path, deleted and binary ones included (their «+++» is /dev/null or absent)
    const header = /^diff --git a\/(\S+) b\/(\S+)/.exec(line);
    if (header) return header[1] === header[2] ? [header[1]!] : [header[1]!, header[2]!];
    if (line.startsWith('+++ ')) return line.slice(4) === '/dev/null' ? [] : [line.slice(4).replace(/^b\//, '')];
    if (line.startsWith('+') && !line.startsWith('+++')) return [line.slice(1)];
    return [];
  });
}

/** Predict the review findings of a diff from policy alone (no brain · same catalogue the contract lint suggests from). */
/** Per changed file: its path and its added lines (a deleted/binary file has a path and no lines). */
export function diffFiles(diff: string): { path: string; lines: string[] }[] {
  const files: { path: string; lines: string[] }[] = [];
  for (const line of diff.split('\n')) {
    const header = /^diff --git a\/(\S+) b\/(\S+)/.exec(line);
    if (header) { files.push({ path: header[2]!, lines: [] }); continue; }
    if (line.startsWith('+++ ')) { const p = line.slice(4).replace(/^b\//, ''); if (p !== '/dev/null' && !files.length) files.push({ path: p, lines: [] }); continue; }
    if (line.startsWith('+')) { if (!files.length) files.push({ path: '', lines: [] }); files[files.length - 1]!.lines.push(line.slice(1)); }
  }
  return files;
}

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

/** Predict the review findings of a diff from policy alone (no brain · same catalogue the contract lint suggests from).
 *  Edges read every changed path and added line · security-4 cores skip test files (fixtures, not shipped behaviour). */
export function predictFindings(diff: string, policy: SelfTriagePolicy): PredictedFinding[] {
  const files = diffFiles(diff);
  const lines = files.flatMap((f) => [...(f.path ? [f.path] : []), ...f.lines]);
  const shipped = files.filter((f) => !TEST_FILE.test(f.path)).flatMap((f) => f.lines);
  const out: PredictedFinding[] = [];
  for (const [group, entry] of Object.entries(policy.edgeCatalogue)) {
    const re = new RegExp(entry.match, 'i');
    const hit = lines.find((line) => re.test(line));
    if (!hit) continue;
    for (const [id, name] of Object.entries(entry.cases)) out.push({ class: 'edge', key: `${group}/${id}`, text: name, evidence: hit.trim().slice(0, 200) });
  }
  for (const [cls, pattern] of Object.entries(policy.securityPatterns)) {
    if (!pattern) continue;
    const re = new RegExp(pattern, 'i');
    const hit = shipped.find((line) => re.test(line));
    if (hit) out.push({ class: policy.securityClass, key: `security4/${cls}`, text: `security-4 ${cls} path touched`, evidence: hit.trim().slice(0, 200) });
  }
  return out;
}

const sceneId = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Compare predictions with the contract: edge in contract = same catalogue key or the case text · core in contract = a core of that security4. */
export function triageAgainstContract(contract: GoalContract | undefined, predicted: readonly PredictedFinding[], policy: SelfTriagePolicy): SelfTriageResult {
  const covered = (f: PredictedFinding): boolean => {
    if (!contract) return false;
    if (f.class !== 'edge') return contract.core.some((row) => `security4/${row.security4}` === f.key);
    return contract.edges.some((row) => row.from_catalogue === f.key || row.case.toLowerCase().includes(f.text.toLowerCase()));
  };
  const inContract = predicted.filter(covered);
  const newEdges = predicted.filter((f) => f.class === 'edge' && !covered(f));
  const newCore = predicted.filter((f) => f.class === 'core' && !covered(f));
  const postLand = predicted.filter((f) => f.class === 'security-post');
  let amended: GoalContract | undefined;
  if (contract && newEdges.length) {
    const device = contract.sim?.device ?? policy.defaultDevice;
    const goal = sceneId(contract.goal ?? 'GOAL') || 'GOAL';
    const used = new Set([...contract.core, ...contract.edges, ...(contract.universe ?? [])].map((row) => row.id));
    let n = contract.edges.length;
    const nextId = (): string => { do n += 1; while (used.has(`E${n}`)); used.add(`E${n}`); return `E${n}`; };
    const rows = newEdges.map((f) => ({
      id: nextId(), case: f.text, expect: 'fixed' as const, from_catalogue: f.key,
      proof: { kind: 'sim' as const, ref: `${device}/${goal}-${policy.edgeSceneInfix}-${sceneId(f.key.split('/')[1] ?? f.key)}`, status: 'new' as const },
    }));
    const { edges_none_reason: _none, ...rest } = contract;
    amended = { ...rest, edges: [...contract.edges, ...rows] };
  }
  return {
    ...(contract?.goal ? { goal: contract.goal } : {}),
    outcome: newCore.length ? 'implement' : !contract ? (predicted.length ? 'no-contract' : 'ready') : newEdges.length ? 'amend' : 'ready',
    predicted, inContract, newEdges, newCore, postLand, ...(amended ? { amended } : {}),
  };
}

/** Share of the actual review findings (catalogue keys) the triage predicted — the done-when measure (#43204 · #43182). */
export function predictedOverlap(predicted: readonly PredictedFinding[], actualKeys: readonly string[]): number {
  if (!actualKeys.length) return 1;
  const keys = new Set(predicted.map((f) => f.key));
  return actualKeys.filter((k) => keys.has(k)).length / actualKeys.length;
}

/** Append `rows` to the goal document's `## CONTRACT` YAML in place — comments, key order and every existing row are kept
 *  (YAML Document edit, not a re-serialization of the parsed object) · an `edges_none_reason` goes once edges exist.
 *  null = no `## CONTRACT` fenced block to edit. */
export function appendContractEdges(document: string, rows: readonly GoalContract['edges'][number][]): string | null {
  const re = /^(## CONTRACT[ \t]*\r?\n\s*```ya?ml[ \t]*\r?\n)([\s\S]*?)(^\s*```[ \t]*\r?$)/m;
  const m = re.exec(document);
  if (!m) return null;
  const doc = parseDocument(m[2]!);
  if (doc.errors.length) return null;
  if (!doc.has('edges')) doc.set('edges', doc.createNode([]));
  for (const row of rows) doc.addIn(['edges'], doc.createNode(row));
  if (rows.length) doc.delete('edges_none_reason');
  return document.slice(0, m.index) + m[1] + doc.toString() + m[3] + document.slice(m.index + m[0].length);
}

/** The PR body section: what was predicted, what is already in the contract, what was appended, what goes back to implement. */
export function renderSelfTriageSection(t: SelfTriageResult, written: { readonly goalFileAmended: boolean; readonly why?: string } = { goalFileAmended: false }): string {
  const list = (rows: readonly PredictedFinding[]) => rows.length ? rows.map((f) => `- \`${f.key}\` ${f.text}`).join('\n') : '- none';
  const edgesHead = t.outcome === 'no-contract' ? '### Predicted edges (the goal has no contract — nothing appended)'
    : written.goalFileAmended ? '### Appended to the goal contract (planned scenes)'
      : t.newEdges.length ? `### Predicted edges outside the contract (not written: ${written.why ?? 'unknown'})` : '### Appended to the goal contract (planned scenes)';
  return [
    '## SELF-TRIAGE',
    `Outcome: **${t.outcome}** · predicted ${t.predicted.length} · in contract ${t.inContract.length} · edges outside ${t.newEdges.length} · core outside contract ${t.newCore.length}`,
    '', edgesHead, list(t.newEdges),
    '', '### Core outside the contract (fix before review)', list(t.newCore),
    ...(t.postLand.length ? ['', '### Security-4 paths touched (post-land security review · not a pre-land fix)', list(t.postLand)] : []),
  ].join('\n');
}

export interface SelfTriageLiveInput {
  readonly goalFile?: string;
  readonly cwd: string;
  /** Diff base (merge-base is taken against it) · default origin/main. */
  readonly base?: string;
  readonly ledgerPath: string;
  readonly pr?: number;
  readonly now?: () => Date;
  readonly policy?: SelfTriagePolicy;
  /** Injected diff (tests/scenes) — default reads `git diff <merge-base>` of cwd (committed ⊕ uncommitted). */
  readonly diff?: string;
}

function gitError(result: SpawnSyncReturns<string>): string {
  return result.stderr?.trim() || result.error?.message || (result.signal ? `signal ${result.signal}` : result.status !== null ? `exit ${result.status}` : 'unknown error');
}

function ownDiff(cwd: string, base: string): string {
  const mb = spawnSync('git', ['merge-base', 'HEAD', base], { cwd, encoding: 'utf8', timeout: 20_000 });
  if (mb.status !== 0) throw new Error(`self-triage: merge-base ${base} failed: ${gitError(mb)}`);
  const d = spawnSync('git', ['diff', mb.stdout.trim()], { cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 256 * 1024 * 1024 });
  if (d.status !== 0) throw new Error(`self-triage: git diff failed: ${gitError(d)}`);
  // new files not yet tracked: open-pr stages the worktree, so they ship in the PR — read them as added lines
  const u = spawnSync('git', ['ls-files', '--others', '--exclude-standard', '-z'], { cwd, encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  if (u.status !== 0) throw new Error(`self-triage: git ls-files failed: ${gitError(u)}`);
  const untracked = u.stdout.split('\0').filter(Boolean).map((path) => {
    let body = '';
    try { if (statSync(join(cwd, path)).size <= UNTRACKED_MAX_BYTES) body = readFileSync(join(cwd, path), 'utf8'); } catch { /* unreadable → path only */ }
    return [`diff --git a/${path} b/${path}`, `+++ b/${path}`, ...body.split('\n').map((l) => `+${l}`)].join('\n');
  });
  return [d.stdout, ...untracked].join('\n');
}

const UNTRACKED_MAX_BYTES = 2 * 1024 * 1024; // not-policy: a read guard for one untracked file, not a judgment threshold

/** Only a goal document inside the worktree ships in the PR — one outside it is never edited (observed as not written). */
export function insideWorktree(goalFile: string, cwd: string): boolean {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', timeout: 10_000 });
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
  const root = real(top.status === 0 ? top.stdout.trim() : cwd);
  const rel = relative(root, real(goalFile));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/** The goal document the PR ships: a relative path is the worktree's · an absolute path inside another checkout of the same repo
 *  maps to the worktree's copy when it exists there (the PR carries the worktree, not the caller's checkout). */
export function worktreeGoalFile(goalFile: string, cwd: string): string {
  if (!isAbsolute(goalFile)) return join(cwd, goalFile);
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: dirname(goalFile), encoding: 'utf8', timeout: 10_000 });
  const wtTop = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', timeout: 10_000 });
  if (top.status !== 0 || wtTop.status !== 0) return goalFile;
  const rel = relative(top.stdout.trim(), goalFile);
  const mapped = join(wtTop.stdout.trim(), rel);
  return top.stdout.trim() !== wtTop.stdout.trim() && !rel.startsWith('..') && existsSync(mapped) ? mapped : goalFile;
}

/** The live step (open-pr): triage the own diff, append new edges to the goal document's contract, write one receipt row. */
export async function runSelfTriage(input: SelfTriageLiveInput): Promise<SelfTriageResult & { section: string; goalFileAmended: boolean; goalFile?: string }> {
  const policy = input.policy ?? loadSelfTriagePolicy();
  const diff = input.diff ?? ownDiff(input.cwd, input.base ?? 'origin/main');
  const goalFile = input.goalFile ? worktreeGoalFile(input.goalFile, input.cwd) : undefined;
  const document = goalFile && existsSync(goalFile) ? readFileSync(goalFile, 'utf8') : '';
  const parsed = document ? contractFromDocument(document) : undefined;
  const contract = parsed && 'value' in parsed ? parsed.value : undefined;
  const result = triageAgainstContract(contract, predictFindings(diff, policy), policy);
  let goalFileAmended = false;
  let why: string | undefined;
  if (result.amended && goalFile && !insideWorktree(goalFile, input.cwd)) why = 'the goal document is outside the worktree (the PR would not carry it)';
  else if (result.amended && goalFile) {
    const appended = result.amended.edges.slice(contract!.edges.length);
    const next = appendContractEdges(document, appended);
    if (next === null) why = 'the goal document has no editable ## CONTRACT YAML block';
    else {
      try { writeFileSync(goalFile, next); goalFileAmended = true; } catch (error) { why = `write failed: ${error instanceof Error ? error.message : String(error)}`; }
    }
  } else if (result.amended) why = 'no goal document';
  const { appendReceiptRow } = await import('../receipt/index.js');
  appendReceiptRow(input.ledgerPath, {
    at: (input.now ?? (() => new Date()))().toISOString(), kind: policy.receiptKind,
    ...(result.goal ? { goal: result.goal } : {}), ...(input.pr ? { pr: input.pr } : {}),
    outcome: result.outcome, contract: contract ? 'present' : parsed && 'error' in parsed && !parsed.missing ? 'unparseable' : 'absent', goalFileAmended,
    ...(why ? { notWritten: why } : {}),
    predicted: result.predicted.map((f) => f.key), newEdges: result.newEdges.map((f) => f.key), newCore: result.newCore.map((f) => f.key),
  });
  return { ...result, section: renderSelfTriageSection(result, { goalFileAmended, ...(why ? { why } : {}) }), goalFileAmended, ...(goalFile ? { goalFile } : {}) };
}
