import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { receiptNameParts } from '../../land-graph/pr-binding.js';
import { preexistingOnly } from '../../land-graph/receipt-rules.js';
import { isRecord } from '../../primitives/guards.js';
import type { SimWorldSummary } from '../../ux-sim/sim-world/types.js';
import { DEFAULT_SIM_POLICY, loadSimEvidencePolicy, type SimEvidencePolicy } from './sim-evidence-policy.js';

/** JUDGE-SIM-TEST-IN-RECEIPT: the PR's own sim test files that its receipt's focused stage ran — only when that stage passed
 *  (raw pass > 0 ∧ fail 0, or the step exit 0). `files` = the PR's files · `focused` = receipt.json `focused`.
 *  JUDGE-MAIN-RED-NOT-BLOCKING: a focused stage whose every failure also fails on main (pregate focusedBaseline · newFailures [] ·
 *  FOCUSED_PREEXISTING_ONLY) passed for this PR — the same «focused exit 0» done-when.ts and the land graph read. */
export function simTestsInReceipt(files: readonly string[] | null, focused: readonly string[] | undefined, result: { readonly pass: number; readonly fail: number } | { readonly exit: number } | null, stepExit: number | null | undefined,
  policy: Pick<SimEvidencePolicy, 'simTests'> = loadSimEvidencePolicy(), baseline?: { readonly mine: number; readonly newFailures: readonly string[] } | null): string[] {
  if (!files?.length || !focused?.length) return [];
  const passed = (result && 'pass' in result ? result.pass > 0 && result.fail === 0 : result && 'exit' in result ? result.exit === 0 : false) || stepExit === 0 || preexistingOnly(baseline);
  if (!passed) return [];
  const ran = new Set(focused);
  const isSim = (f: string) => f.endsWith('.test.ts') && (policy.simTests.paths.some(p => f.startsWith(p)) || policy.simTests.suffixes.some(x => f.endsWith(x)));
  return [...new Set(files.filter(f => isSim(f) && ran.has(f)))].sort();
}

export interface SimSummaryIn { readonly runId: string; readonly summary: Pick<SimWorldSummary, 'scenarios'> & Partial<SimWorldSummary> }

export const SIM_E4_PREFIX = 'E4 sim receipt — ';

/** Render only the desk's successful, pinned execution. Checklist text is a pointer to this record. */
export function simE4Receipt(job: import('../gate-desk/index.js').Job, scope: { cell: string; version: string; pr: number; head: string }): string | null {
  const { cell, version, pr, head } = scope;
  const { world, scene } = job.params;
  if (job.kind !== 'sim-scene' || job.by !== 'JUDGE-BUTLER' || job.status !== 'done' || job.result?.rc !== 0 ||
      !/^[a-f0-9]{40}$/u.test(head) || job.result.simHead !== head ||
      job.params.cell !== cell || job.params.version !== version || job.params.pr !== String(pr) || job.params.head !== head ||
      !/^sim-scene-[a-f0-9]{16}$/u.test(job.key) || !Number.isSafeInteger(job.attempt) || job.attempt < 1 ||
      ![cell, version, world, scene].every(s => typeof s === 'string' && /^[\w.-]+$/u.test(s))) return null;
  return `${SIM_E4_PREFIX}${job.key}/${job.attempt} · 칸 ${cell} · 판 ${version} · pr=${pr} · head=${head} · ${world}/${scene} · rc 0`;
}

/** Parse one rendered E4 receipt line back into its scope · a malformed (damaged, truncated, hand-written) line is null. */
export function parseSimE4Receipt(line: string): { key: string; attempt: number; cell: string; version: string; pr: number; head: string; world: string; scene: string } | null {
  const m = /^E4 sim receipt — (sim-scene-[a-f0-9]{16})\/(\d+) · 칸 ([\w.-]+) · 판 ([\w.-]+) · pr=(\d+) · head=([a-f0-9]{40}) · ([\w.-]+)\/([\w.-]+) · rc 0$/u.exec(line.trim());
  if (!m) return null;
  const attempt = Number(m[2]); const pr = Number(m[5]);
  if (!Number.isSafeInteger(attempt) || attempt < 1 || !Number.isSafeInteger(pr)) return null;
  return { key: m[1]!, attempt, cell: m[3]!, version: m[4]!, pr, head: m[6]!, world: m[7]!, scene: m[8]! };
}

/** True only when every required scene has a well-formed receipt line scoped to THIS cell, version and the PR's current landed head
 *  — a mere SIM_E4_PREFIX, a damaged line, another cell/version, or an old head does not count (the green re-run goes ahead). */
export function currentSimE4Receipts(evidence: string, scope: { cell: string; version: string; prs: readonly { pr: number; head: string }[]; scenes: readonly { world: string; scene: string }[] }): boolean {
  if (!scope.scenes.length) return false;
  const rs = evidence.split(/\r?\n/u).map(parseSimE4Receipt).filter((r): r is NonNullable<typeof r> => !!r &&
    r.cell === scope.cell && r.version === scope.version && scope.prs.some(p => p.pr === r.pr && p.head === r.head));
  return scope.scenes.every(s => rs.some(r => r.world === s.world && r.scene === s.scene));
}

/** Validate a fresh seed returned by the desk runner on its explicitly pinned checkout. */
export function passingSimSeed(text: string | undefined, expected: { runId: string; head: string; scene: string; world: string; seed: number }, policy: SimEvidencePolicy): boolean {
  if (!text) return false;
  try {
    const s = JSON.parse(text) as SimWorldSummary;
    return s.schema === 'sim-world.summary/1' && s.ok === true && s.runId === expected.runId &&
      s.sourceHead === expected.head && s.seed === expected.seed && s.scenarios.length === policy.engines.length &&
      policy.engines.every(engine => s.scenarios.some(r => r.engine === engine && r.world === expected.world &&
        r.scenario === expected.scene && r.seed === expected.seed && policy.passVerdicts.includes(r.verdict)));
  } catch { return false; }
}

/** JUDGE-SCENE-FAIL-REASON (12-10 · 15 cells «no-receipt» for 10 h): a pinned (version-scoped) seed that did not pass, with WHY.
 *  The desk used to say only «sim receipt missing or invalid for the pinned checkout» and kept no summary, so the butler read
 *  «no receipt» and re-ran the same head every retry window — while the runs were measured: the scene at that head still
 *  expected RED (a C1 baseline · the implementation not in that head). `bound` = the summary is this run's (schema · run id ·
 *  source head · seed) — a bound failing summary is a real verdict the judge may read (unmet → the writer), never a pass. */
/** The head has the scene and not what the scene asks for: only a new head can turn it green. */
export const HEAD_LACKS_IT = 'the scene at this head still expects RED';
export type ScopedSeedVerdict = { readonly pass: true } | { readonly pass: false; readonly bound: boolean; readonly expectsRed: boolean; readonly why: string };
export function scopedSeedVerdict(text: string | undefined, expected: { runId: string; head: string; scene: string; world: string; seed: number }, policy: SimEvidencePolicy): ScopedSeedVerdict {
  if (!text) return { pass: false, bound: false, expectsRed: false, why: 'no summary.json from the run' };
  let s: SimWorldSummary;
  try { s = JSON.parse(text) as SimWorldSummary; } catch { return { pass: false, bound: false, expectsRed: false, why: 'summary.json unreadable' }; }
  if (passingSimSeed(text, expected, policy)) return { pass: true };
  const bound = s.schema === 'sim-world.summary/1' && s.runId === expected.runId && s.sourceHead === expected.head && s.seed === expected.seed;
  if (!bound) return { pass: false, bound: false, expectsRed: false, why: `summary not bound to this run (run id ${String(s.runId)} · source head ${String(s.sourceHead ?? '-').slice(0, 12)} · seed ${String(s.seed)})` };
  const recs = (Array.isArray(s.scenarios) ? s.scenarios : []).filter(r => r.scenario === expected.scene && r.world === expected.world);
  const list = recs.map(r => `${r.verdict}@${r.engine}${r.observedReason ? `(${String(r.observedReason).slice(0, 60)})` : ''}`).join(' ');
  const expectsRed = recs.length > 0 && recs.every(r => r.expected === 'red');
  return { pass: false, bound: true, expectsRed,
    why: `${list || 'no record of the scene'}${expectsRed ? ` — ${HEAD_LACKS_IT} (baseline only · the implementation is not in this head)` : ''}` };
}

/** JUDGE-MAIN-RED-NOT-BLOCKING: the main commit (12 hex) a main baseline run id names (`main_red.baseline_run_id`) · null = not one. */
export function mainBaselineHead(runId: string, policy: Pick<SimEvidencePolicy, 'mainRed'> = loadSimEvidencePolicy()): string | null {
  const m = baselineForm(policy.mainRed.baselineRunId).exec(runId);
  return m ? m[1]!.toLowerCase() : null;
}

const baselineForms = new Map<string, RegExp>();
function baselineForm(pattern: string): RegExp {
  const known = baselineForms.get(pattern);
  if (known) return known;
  const [pre, post] = pattern.split('{head12}') as [string, string | undefined];
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const form = new RegExp(`^${esc(pre)}([0-9a-f]{12})${esc(post ?? '')}(?:-|$)`, 'iu');
  baselineForms.set(pattern, form);
  return form;
}

const RUN_NAMES_MAX = 100_000;   // not-policy: six times the runs that headquarters keeps
let runNames = { pr: '', main: '', of: new Map<string, RunName>() };
export interface RunName { readonly pr: { readonly pr: number; readonly head12: string } | null; readonly main12: string | null }
/** RUN-NAMES-READ-ONCE: what a run id says never changes, and the judge asks all of them again for each of its 1,600 cells: 12-29 this was the largest
 *  part of its own CPU time. Read once per process and pattern. */
export function runName(runId: string, policy: Pick<SimEvidencePolicy, 'mainRed' | 'runIdBinding'>): RunName {
  if (runNames.pr !== policy.runIdBinding || runNames.main !== policy.mainRed.baselineRunId || runNames.of.size >= RUN_NAMES_MAX)
    runNames = { pr: policy.runIdBinding, main: policy.mainRed.baselineRunId, of: new Map() };
  let said = runNames.of.get(runId);
  if (!said) runNames.of.set(runId, said = { pr: receiptNameParts(runId, policy.runIdBinding), main12: mainBaselineHead(runId, policy) });
  return said;
}

/** JUDGE-MAIN-RED-NOT-BLOCKING ③: sim world summaries a PR comment / body carries verbatim (a fenced JSON block of
 *  `schema: sim-world.summary/1` with its runId and scenarios — what `eln --test sim world run` writes). Only the shape is read
 *  here; whether a run id binds the PR head is assessSimEvidence's (the same run_id_binding as every summary on disk). */
export function simSummariesInText(text: string | null | undefined): SimSummaryIn[] {
  if (!text) return [];
  const out: SimSummaryIn[] = [];
  const take = (v: unknown) => {
    if (!isRecord(v) || v.schema !== 'sim-world.summary/1' || typeof v.runId !== 'string' || !Array.isArray(v.scenarios)) return;
    out.push({ runId: v.runId, summary: v as unknown as SimSummaryIn['summary'] });
  };
  for (const m of text.matchAll(/```[a-z]*\r?\n([\s\S]*?)```/giu)) {
    try { const v: unknown = JSON.parse(m[1]!); if (Array.isArray(v)) v.forEach(take); else take(v); } catch { /* not JSON */ }
  }
  return out;
}

const expand = (root: string): string => (root.startsWith('~/') ? join(homedir(), root.slice(2)) : root);
/** SUPERVISORS-EXECUTE-NOT-PROPOSE: the test universe a self-run writes into — the first sim_evidence root (resolved), so the
 *  reader below finds its summaries. */
export const simEvidenceRunRoot = (policy: SimEvidencePolicy = loadSimEvidencePolicy()): string => expand(policy.roots[0] ?? DEFAULT_SIM_POLICY.roots[0]!);

const summariesByRoot = new Map<string, Map<string, SimSummaryIn>>();

/** Parsed JSON is shared across calls. Protect nested records as well as the summary itself. */
function freezeSummary(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  for (const child of Object.values(value)) freezeSummary(child);
  Object.freeze(value);
}

/** Live reader: <root>/sim-world/<runId>/summary.json for runIds shaped like a PR-head binding («<digits>-<hex12>…») or a main
 *  baseline (`main_red.baseline_run_id` · «main-<hex12>…»). */
export function readSimSummaries(policy: SimEvidencePolicy = loadSimEvidencePolicy(), unread?: (summaryPath: string) => void): SimSummaryIn[] {
  const out: SimSummaryIn[] = [];
  for (const root of policy.roots) {
    const dir = resolve(expand(root), 'sim-world');
    let names: string[];
    try { names = readdirSync(dir); } catch (error) {
      if (isRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) summariesByRoot.delete(dir);
      continue;
    }
    const memo = summariesByRoot.get(dir) ?? new Map<string, SimSummaryIn>();
    summariesByRoot.set(dir, memo);
    const present = new Set(names);
    for (const runId of memo.keys()) if (!present.has(runId)) memo.delete(runId);
    for (const runId of names) {
      if (!/^\d+-[0-9a-f]{12}/iu.test(runId) && !mainBaselineHead(runId, policy)) continue;
      const previous = memo.get(runId);
      if (previous) {
        out.push(previous);
        continue;
      }
      try {
        const summary = JSON.parse(readFileSync(join(dir, runId, 'summary.json'), 'utf8')) as SimSummaryIn['summary'];
        if (!Array.isArray(summary?.scenarios)) { unread?.(join(dir, runId, 'summary.json')); continue; }
        freezeSummary(summary);
        const entry = Object.freeze({ runId, summary });
        memo.set(runId, entry);
        out.push(entry);
      } catch { unread?.(join(dir, runId, 'summary.json')); /* unreadable summary = not evidence */ }
    }
  }
  return out;
}

/** One round's reader. A new or removed run changes its root folder; a run still without a readable summary is looked at again by itself.
 *  HQ keeps more than 15,000 run folders, so they are never looked at one by one. */
export function roundSimSummaries(policy: SimEvidencePolicy = loadSimEvidencePolicy()): () => SimSummaryIn[] {
  const dirs = policy.roots.map(root => resolve(expand(root), 'sim-world'));
  let previous: string | undefined, value: SimSummaryIn[] | undefined, waiting = new Map<string, string>();
  const fileStamp = (path: string): string => { try { const s = statSync(path, { bigint: true, throwIfNoEntry: false }); return s ? `${s.ino}:${s.size}:${s.mtimeNs}` : 'missing'; } catch { return 'unreadable'; } };
  const stamp = (): string | undefined => {
    try {
      return dirs.map(dir => {
        const s = statSync(dir, { bigint: true, throwIfNoEntry: false });
        return s ? `${s.dev}:${s.ino}:${s.mtimeNs}:${s.ctimeNs}` : 'missing';
      }).join('|');
    } catch { return undefined; }
  };
  return () => {
    const before = stamp();
    if (value && before !== undefined && before === previous && ![...waiting].some(([path, was]) => fileStamp(path) !== was)) return value;
    waiting = new Map();
    value = readSimSummaries(policy, path => waiting.set(path, fileStamp(path)));
    // Taken before the read: a folder that changed while it was read is read again next time.
    previous = before;
    return value;
  };
}

/**
 * SIM-RECEIPT-CARRY: one shared receipt root. A run whose id binds a PR head («<pr>-<head12>…») copies its summary.json to
 * `<publish.root>/sim-world/<runId>/summary.json` — locally when this host is `publish.host` (or none is named), else over
 * ssh to that host — so the judge reads it whichever host or worktree ran it. Never fails the run: returns the line to print.
 */
export function publishSimReceipt(summaryPath: string, runId: string, policy: SimEvidencePolicy = loadSimEvidencePolicy(),
  io: { readonly hqHost?: () => string | null; readonly onPublishHost?: (host: string) => boolean; readonly ssh?: (host: string, remoteCmd: string, input: string) => number } = {}): string | null {
  if (!policy.publish.root || !receiptNameParts(runId, policy.runIdBinding)) return null;
  const host = policy.publish.host === 'hq' ? (io.hqHost ?? hqHostLive)() : policy.publish.host;
  const onHost = !host || (io.onPublishHost ?? onPublishHostLive)(host);
  try {
    if (onHost) {
      const dir = join(expand(policy.publish.root), 'sim-world', runId);
      const to = join(dir, 'summary.json');
      if (resolve(to) === resolve(summaryPath)) return null;
      mkdirSync(dir, { recursive: true });
      copyFileSync(summaryPath, to);
      return `sim receipt published: ${to}`;
    }
    const remoteRoot = policy.publish.root.startsWith('~/') ? `"$HOME"/${shq(policy.publish.root.slice(2))}` : shq(policy.publish.root);
    const remoteDir = `${remoteRoot}/sim-world/${shq(runId)}`;
    const rc = (io.ssh ?? sshLive)(host, `mkdir -p ${remoteDir} && cat > ${remoteDir}/summary.json`, readFileSync(summaryPath, 'utf8'));
    return rc === 0 ? `sim receipt published: ${host}:${policy.publish.root}/sim-world/${runId}/summary.json` : `sim receipt NOT published (ssh ${host} rc ${rc}) — the judge will not see ${runId}`;
  } catch (e) { return `sim receipt NOT published — ${String(e).slice(0, 160)}`; }
}
/** The resource-facts HQ host (src/kit/resource-facts hqHosts) — null when the facts name none (then the copy stays local). */
function hqHostLive(): string | null {
  try { return (require('../resource-facts/route.js') as typeof import('../resource-facts/route.js')).hqHosts()[0] ?? null; } catch { return null; }
}
const shq = (t: string): string => `'${t.replaceAll("'", "'\\''")}'`;
/** This machine is `host` ⇔ `ssh -G <host>` names a hostname that is this machine's hostname or one of its own addresses. */
function onPublishHostLive(host: string): boolean {
  const { hostname, networkInterfaces } = require('node:os') as typeof import('node:os');
  const g = spawnSync('ssh', ['-G', host], { encoding: 'utf8', timeout: 5_000 });
  const target = (g.stdout ?? '').split('\n').find(l => l.startsWith('hostname '))?.slice(9).trim().toLowerCase() ?? host.toLowerCase();
  const me = hostname().toLowerCase();
  if (target === me || target.split('.')[0] === me.split('.')[0]) return true;
  const mine = new Set(Object.values(networkInterfaces()).flatMap(a => a ?? []).map(a => a.address.toLowerCase()));
  if (mine.has(target)) return true;
  const look = spawnSync(process.platform === 'darwin' ? 'dscacheutil' : 'getent', process.platform === 'darwin' ? ['-q', 'host', '-a', 'name', target] : ['ahosts', target], { encoding: 'utf8', timeout: 5_000 });
  const addrs = (look.stdout ?? '').split('\n').map(l => l.replace(/^(ip_address|ipv6_address):\s*/u, '').trim().split(/\s+/u)[0]!.toLowerCase()).filter(Boolean);
  return addrs.some(a => mine.has(a));
}
const sshLive = (host: string, remoteCmd: string, input: string): number =>
  spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, remoteCmd], { input, encoding: 'utf8', timeout: 60_000 }).status ?? 1;
