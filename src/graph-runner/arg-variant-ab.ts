import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { graphDocument } from '../graph-v2/graph-document.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { proposeGraphTemplatePromotion } from '../self-implement/graph-template-promotion.js';
import { parseGraphTemplateYaml, type GraphTemplateSpec } from '../self-implement/graph-yaml.js';
import { argAdjustmentPolicy, withArgNodeAdjustments, type ArgNodeAdjustment } from './arg-node-adjustment.js';
import type { InProcessHandler } from './in-process-registry.js';
import { runGraph } from './runner.js';

export interface ArgVariantAbPolicy { readonly minTrials: number; readonly maxTrials: number; readonly tieBand: number; readonly minThroughputRatio: number; readonly trialTimeoutMs: number; readonly preWork?: { readonly graph: string; readonly entry: string; readonly work: string; readonly terminals: readonly string[] } }
export interface ArgVariantTrialResult { readonly seed: number; readonly ok: boolean; readonly status: string; readonly throughput: number; readonly path: readonly string[]; readonly error?: string }
export type ArgVariantAbVerdict = 'b-better' | 'a-better' | 'tie' | 'b-regressed' | 'invalid';
export interface ArgVariantAbComparison {
  readonly runs: number; readonly passA: number; readonly passB: number; readonly bNewFailures: readonly number[];
  readonly throughputBefore: number; readonly throughputAfter: number; readonly throughputRatio: number | null;
  readonly tieBand: number; readonly minThroughputRatio: number;
}
export interface ArgVariantPromotionPr {
  readonly url: string;
  readonly number: number;
  readonly branch: string;
  readonly base: string;
  readonly nextVersion: number;
  readonly targetGraphPath: string;
  readonly previousGraphHash: string;
  readonly promotedGraphHash: string;
}
export interface ArgVariantPromotionPrPort {
  readonly baseBranch?: string;
  readonly gitEnv?: Readonly<Record<string, string | undefined>>;
  readonly runGh?: (command: 'gh', args: readonly string[], cwd?: string) => { readonly status: number | null; readonly stdout: string; readonly stderr: string };
}
export interface ArgVariantAbReceipt {
  readonly schema: 'arg-variant-ab@1'; readonly abId: string; readonly graphId: string;
  readonly edits: readonly ArgNodeAdjustment[]; readonly trials: readonly number[];
  readonly baseline: readonly ArgVariantTrialResult[]; readonly candidate: readonly ArgVariantTrialResult[];
  readonly comparison: ArgVariantAbComparison; readonly verdict: ArgVariantAbVerdict;
  readonly promote: boolean; readonly rationale: string; readonly digest: string;
  readonly promotionPr?: ArgVariantPromotionPr;
}
export interface ArgVariantAbRequest {
  readonly root: string; readonly targetGraphPath: string; readonly edits: readonly ArgNodeAdjustment[];
  readonly trials: readonly number[]; readonly policyPath?: string; readonly supervisorId?: string;
  readonly targetRunId?: string; readonly gateEventId?: string;
  /** Effective run-local graph before apply; candidate edits use the same validated transformer. */
  readonly baselineGraph?: GraphTemplateSpec;
  readonly promotionPr?: ArgVariantPromotionPrPort;
  readonly createTrialHandlers: (ctx: { readonly side: 'a' | 'b'; readonly seed: number; readonly signal: AbortSignal }) =>
    { readonly handlers: Record<string, InProcessHandler>; readonly readThroughput: () => number };
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round = (v: number): number => Math.round(v * 1e6) / 1e6;

/** Load and clamp ARG variant A/B thresholds from policy YAML; fails closed on missing or invalid fields. */
export function loadArgVariantAbPolicy(policyPath = join(policiesDir(), 'arg-node-adjustment.yaml')): ArgVariantAbPolicy {
  const ab = (parseYaml(readFileSync(policyPath, 'utf8')) as { ab?: Record<string, unknown> } | null)?.ab;
  if (!ab || typeof ab !== 'object' || Array.isArray(ab)) throw new Error('Invalid ARG variant A/B policy');
  const finite = (key: string): number => {
    const v = ab[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Invalid ARG variant A/B policy field: ${key}`);
    return v;
  };
  const minTrials = clamp(Math.floor(finite('min_trials')), 1, 10);
  const p = ab.pre_work as Record<string, unknown> | undefined;
  if (p !== undefined && (!p || typeof p !== 'object' || typeof p.graph !== 'string' || !p.graph || typeof p.entry !== 'string' || !p.entry || typeof p.work !== 'string' || !p.work || !Array.isArray(p.terminals) || !p.terminals.length || p.terminals.some(x => typeof x !== 'string' || !x))) throw new Error('Invalid ARG variant A/B pre_work policy');
  return { minTrials, maxTrials: clamp(Math.floor(finite('max_trials')), minTrials, 20), tieBand: clamp(finite('tie_band'), 0, 1),
    minThroughputRatio: clamp(finite('min_throughput_ratio'), 1, 100), trialTimeoutMs: clamp(Math.floor(finite('trial_timeout_ms')), 10, 2 ** 31 - 1),
    ...(p ? { preWork: { graph: p.graph as string, entry: p.entry as string, work: p.work as string, terminals: p.terminals as string[] } } : {}) };
}

/** Pure paired comparison of baseline (A) vs candidate variant (B) trials against policy thresholds. */
export function compareArgVariantRuns(
  baseline: readonly ArgVariantTrialResult[], candidate: readonly ArgVariantTrialResult[],
  policy: Pick<ArgVariantAbPolicy, 'tieBand' | 'minThroughputRatio'> & Partial<Pick<ArgVariantAbPolicy, 'minTrials' | 'preWork'>>,
  graphId?: string,
): { comparison: ArgVariantAbComparison; verdict: ArgVariantAbVerdict; promote: boolean; rationale: string } {
  const empty: ArgVariantAbComparison = { runs: 0, passA: 0, passB: 0, bNewFailures: [], throughputBefore: 0,
    throughputAfter: 0, throughputRatio: null, tieBand: policy.tieBand, minThroughputRatio: policy.minThroughputRatio };
  if (baseline.length === 0 || baseline.length !== candidate.length)
    return { comparison: empty, verdict: 'invalid', promote: false, rationale: 'Paired A/B trials are missing or mismatched' };
  const bySeedB = new Map(candidate.map(row => [row.seed, row]));
  if (bySeedB.size !== candidate.length || new Set(baseline.map(row => row.seed)).size !== baseline.length)
    return { comparison: empty, verdict: 'invalid', promote: false, rationale: 'Duplicate paired trial seed' };
  let passA = 0, passB = 0, throughputBefore = 0, throughputAfter = 0;
  let runs = 0;
  const bNewFailures: number[] = [];
  for (const rowA of baseline) {
    const rowB = bySeedB.get(rowA.seed);
    if (!rowB || rowA.error || rowA.status === 'timeout' || (!rowA.ok && (rowB.error || rowB.status === 'timeout')) ||
        !Number.isFinite(rowA.throughput) || !Number.isFinite(rowB.throughput) || rowA.throughput < 0 || rowB.throughput < 0)
      return { comparison: empty, verdict: 'invalid', promote: false, rationale: 'Invalid paired trial seed or throughput measurement' };
    if (policy.preWork && graphId === policy.preWork.graph) {
      const pre = policy.preWork;
      const beforeWork = (row: ArgVariantTrialResult) => !row.error && row.status === 'failed' && row.path[0] === pre.entry &&
        pre.terminals.includes(row.path.at(-1) ?? '') && !row.path.includes(pre.work);
      if (beforeWork(rowA) || beforeWork(rowB)) continue;
    }
    runs++;
    if (rowA.ok) passA += 1;
    if (rowB.ok) passB += 1;
    if (rowA.ok && !rowB.ok) bNewFailures.push(rowA.seed);
    throughputBefore += rowA.throughput;
    throughputAfter += rowB.throughput;
  }
  const throughputRatio = throughputBefore > 0 ? round(throughputAfter / throughputBefore) : null;
  const comparison: ArgVariantAbComparison = { runs, passA, passB, bNewFailures, throughputBefore,
    throughputAfter, throughputRatio, tieBand: policy.tieBand, minThroughputRatio: policy.minThroughputRatio };
  if (runs < (policy.minTrials ?? 1)) return { comparison, verdict: 'invalid', promote: false, rationale: 'Too few eligible paired trials' };
  if (bNewFailures.length > 0) return { comparison, verdict: 'b-regressed', promote: false, rationale: 'Candidate variant B failed a trial that baseline A passed' };
  if (passB < passA) return { comparison, verdict: 'b-regressed', promote: false, rationale: 'Candidate variant B completed fewer trials than baseline A' };
  if (throughputRatio !== null && throughputRatio < 1 - policy.tieBand) return { comparison, verdict: 'b-regressed', promote: false, rationale: 'Candidate variant B throughput regressed beyond the tie band' };
  if (passB > passA) return { comparison, verdict: 'b-better', promote: true, rationale: 'Candidate variant B completed more trials than baseline A' };
  if (throughputBefore === 0 && throughputAfter === 0) return { comparison, verdict: 'tie', promote: false, rationale: 'Both variants recorded zero throughput' };
  if (throughputBefore === 0 && throughputAfter > 0) return { comparison, verdict: 'b-better', promote: true, rationale: 'Candidate variant B produced positive throughput over zero baseline' };
  if (throughputRatio! >= policy.minThroughputRatio && throughputRatio! > 1 + policy.tieBand)
    return { comparison, verdict: 'b-better', promote: true, rationale: 'Candidate variant B improved throughput beyond the policy threshold' };
  return { comparison, verdict: 'tie', promote: false, rationale: 'Candidate variant B throughput stayed within the tie band' };
}

function materializeCandidateYaml(sourceYaml: string, file: string, adjusted: GraphTemplateSpec, edits: readonly ArgNodeAdjustment[], version?: number): string {
  const doc = graphDocument(sourceYaml, file) as Record<string, unknown>;
  const byId = new Map((Array.isArray(doc.nodes) ? (doc.nodes as Record<string, unknown>[]) : []).map(n => [String(n.node_id ?? ''), n]));
  const cloneSources = new Map(edits.map(e => [e.nodeId, e.sourceNodeId]));
  return stringifyYaml({
    ...doc, ...(version !== undefined ? { version } : {}), entry_node: adjusted.entryNode,
    nodes: adjusted.nodes.map(n => ({ ...(byId.get(n.nodeId) ?? byId.get(cloneSources.get(n.nodeId) ?? '') ?? {}), node_id: n.nodeId, kind: n.kind, recipe: n.recipe, max_visits: n.maxVisits })),
    edges: adjusted.edges.map(e => ({ from: e.from, ...(e.to !== undefined ? { to: e.to } : { on: e.on, ...(e.map ? { map: e.map } : {}),
      ...(e.branches ? { branches: e.branches, join: e.join, ...(e.warningBranches ? { warning_branches: e.warningBranches } : {}) } : {}) }), ...(e.fallback ? { fallback: e.fallback } : {}) })),
  });
}

function runGit(cwd: string, args: readonly string[], gitEnv?: Readonly<Record<string, string | undefined>>): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync('git', [...args], { cwd, env: gitEnv ? { ...process.env, ...gitEnv } : process.env, encoding: 'utf8' });
  return { status: r.status, stdout: (r.stdout ?? '').trim(), stderr: (r.stderr ?? '').trim() };
}

function createTemplatePromotionPr(input: {
  readonly abId: string;
  readonly runDir: string;
  readonly targetGraphPath: string;
  readonly sourceYaml: string;
  readonly currentTemplate: GraphTemplateSpec;
  readonly adjusted: GraphTemplateSpec;
  readonly edits: readonly ArgNodeAdjustment[];
  readonly comparison: ArgVariantAbComparison;
  readonly rationale: string;
  readonly port?: ArgVariantPromotionPrPort;
}): ArgVariantPromotionPr | undefined {
  const targetAbs = resolve(input.targetGraphPath);
  const topProbe = runGit(dirname(targetAbs), ['rev-parse', '--show-toplevel'], input.port?.gitEnv);
  if (topProbe.status !== 0 || !topProbe.stdout) {
    if (input.port) throw new Error(`Template promotion PR requires a git repository: ${topProbe.stderr || 'not a git repository'}`);
    return undefined;
  }
  const repoTop = resolve(topProbe.stdout);
  const relTarget = relative(repoTop, targetAbs);
  if (!relTarget || relTarget.startsWith('..') || isAbsolute(relTarget)) {
    throw new Error(`Target graph path is outside git repository: ${targetAbs}`);
  }
  if (!input.port && runGit(repoTop, ['ls-files', '--error-unmatch', '--', relTarget]).status !== 0) {
    return undefined;
  }
  const nextVersion = input.currentTemplate.version + 1;
  const promotedYaml = materializeCandidateYaml(input.sourceYaml, input.targetGraphPath, input.adjusted, input.edits, nextVersion);
  const proposal = proposeGraphTemplatePromotion({
    currentSource: input.sourceYaml,
    candidateSource: promotedYaml,
    reason: input.rationale,
    evidenceRunIds: [input.abId],
  });
  if (!proposal.ok) throw new Error(`Invalid template promotion: ${proposal.errors.join('; ')}`);

  const base = input.port?.baseBranch ?? 'main';
  const baseRef = runGit(repoTop, ['rev-parse', '--verify', `origin/${base}`], input.port?.gitEnv).status === 0
    ? `origin/${base}`
    : runGit(repoTop, ['rev-parse', '--verify', base], input.port?.gitEnv).status === 0 ? base : 'HEAD';
  const branch = `arg-template-promote/${proposal.promotion.graphId}-v${nextVersion}-${input.abId}`;
  const worktreeDir = join(input.runDir, 'promote-worktree');
  const title = `feat(graph): promote ${proposal.promotion.graphId} template to v${nextVersion} (${input.abId})`;
  const body = [
    `Promote \`${proposal.promotion.graphId}\` template from v${input.currentTemplate.version} to v${nextVersion} after paired A/B win.`,
    '',
    `- **AB ID**: \`${input.abId}\``,
    `- **Target**: \`${relTarget}\``,
    `- **Previous Hash**: \`${proposal.promotion.previousGraphHash}\``,
    `- **Promoted Hash**: \`${proposal.promotion.promotedGraphHash}\``,
    `- **Comparison**: runs=${input.comparison.runs}, passA=${input.comparison.passA}, passB=${input.comparison.passB}, ratio=${input.comparison.throughputRatio ?? 'n/a'}`,
    `- **Rationale**: ${input.rationale}`,
  ].join('\n');

  const execGit = (cwd: string, args: readonly string[]) => {
    const res = runGit(cwd, args, input.port?.gitEnv);
    if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
    return res.stdout;
  };
  const runGh = input.port?.runGh ?? ((command: 'gh', args: readonly string[], cwd?: string) => {
    const r = spawnSync(command, [...args], { cwd, encoding: 'utf8' });
    return { status: r.status, stdout: (r.stdout ?? '').trim(), stderr: (r.stderr ?? '').trim() };
  });

  try {
    execGit(repoTop, ['worktree', 'add', '-b', branch, worktreeDir, baseRef]);
    const worktreeTarget = join(worktreeDir, relTarget);
    mkdirSync(dirname(worktreeTarget), { recursive: true });
    writeFileSync(worktreeTarget, proposal.promotion.promotedSource, 'utf8');
    execGit(worktreeDir, ['add', '--', relTarget]);
    execGit(worktreeDir, ['-c', 'user.name=elanous-arg', '-c', 'user.email=arg@elanous.local', 'commit', '-m', title]);
    execGit(worktreeDir, ['push', '-u', 'origin', branch]);
    const gh = runGh('gh', ['pr', 'create', '--draft', '--base', base, '--head', branch, '--title', title, '--body', body], worktreeDir);
    const url = gh.stdout.trim();
    const match = /\/pull\/(\d+)/.exec(url);
    if (gh.status !== 0 || !match) {
      throw new Error(`gh pr create failed (status ${gh.status}): ${gh.stderr || url || 'missing PR URL'}`);
    }
    return {
      url,
      number: Number(match[1]),
      branch,
      base,
      nextVersion,
      targetGraphPath: relTarget,
      previousGraphHash: proposal.promotion.previousGraphHash,
      promotedGraphHash: proposal.promotion.promotedGraphHash,
    };
  } finally {
    runGit(repoTop, ['worktree', 'remove', '--force', worktreeDir], input.port?.gitEnv);
    rmSync(worktreeDir, { recursive: true, force: true });
  }
}

async function runOneTrial(graphPath: string, side: 'a' | 'b', seed: number, trialRoot: string, timeoutMs: number,
  createTrialHandlers: ArgVariantAbRequest['createTrialHandlers']): Promise<ArgVariantTrialResult> {
  const controller = new AbortController();
  let timedOut = false, timer: ReturnType<typeof setTimeout> | undefined;
  const trial = createTrialHandlers({ side, seed, signal: controller.signal });
  try {
    // Abort at the deadline, but retain ownership until the runner and its handler settle.
    // In-process handlers cannot be forcibly stopped; rollback must never race their cleanup.
    timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    const state = await runGraph(graphPath, { deps: { root: trialRoot, inProcessHandlers: trial.handlers }, quiet: true, signal: controller.signal });
    if (timedOut || controller.signal.aborted) return { seed, ok: false, status: 'timeout', throughput: 0, path: state.path, error: 'ARG variant A/B trial timeout' };
    return { seed, ok: state.status === 'done', status: state.status, throughput: trial.readThroughput(), path: state.path };
  } catch (error) {
    return { seed, ok: false, status: timedOut || controller.signal.aborted ? 'timeout' : 'failed', throughput: 0, path: [], error: String(error) };
  } finally { if (timer !== undefined) clearTimeout(timer); }
}

/** Run a paired A/B comparison of baseline vs ARG-adjusted graph variant in isolated roots and journal the verdict. */
export async function runArgVariantAb(request: ArgVariantAbRequest): Promise<{ receipt: ArgVariantAbReceipt; receiptPath: string }> {
  const policy = loadArgVariantAbPolicy(request.policyPath);
  const sourceYaml = readFileSync(request.targetGraphPath, 'utf8');
  const parsed = parseGraphTemplateYaml(sourceYaml, request.targetGraphPath);
  if (!parsed.template || parsed.errors.length > 0) throw new Error(`Invalid target graph for ARG variant A/B: ${parsed.errors.join('; ')}`);
  const graphId = parsed.template.graphId, abId = `ab-${randomUUID().slice(0, 12)}`;
  const abRoot = resolve(request.root, 'graph-supervisors', 'variant-ab');
  const ledgerPath = resolve(request.root, 'graph-supervisors', 'actions.jsonl'), receiptPath = join(abRoot, `${abId}.json`);
  const record = (baseline: readonly ArgVariantTrialResult[], candidate: readonly ArgVariantTrialResult[],
    comparison: ArgVariantAbComparison, verdict: ArgVariantAbVerdict, promote: boolean, rationale: string, promotionPr?: ArgVariantPromotionPr) => {
    const digest = createHash('sha256').update(JSON.stringify({ graphId, edits: request.edits, trials: request.trials, verdict, comparison })).digest('hex');
    const receipt: ArgVariantAbReceipt = { schema: 'arg-variant-ab@1', abId, graphId, edits: request.edits,
      trials: request.trials, baseline, candidate, comparison, verdict, promote, rationale, digest,
      ...(promotionPr ? { promotionPr } : {}) };
    mkdirSync(abRoot, { recursive: true });
    const tmp = `${receiptPath}.${randomUUID()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(receipt, null, 2)}\n`);
    renameSync(tmp, receiptPath);
    appendFileSync(ledgerPath, `${JSON.stringify({ supervisorId: request.supervisorId ?? 'arg-variant-ab', targetGraphId: graphId,
      ...(request.targetRunId ? { targetRunId: request.targetRunId } : {}), ...(request.gateEventId ? { gateEventId: request.gateEventId } : {}),
      verb: 'ab-compare', outcome: verdict === 'b-better' ? 'ok' : verdict === 'tie' ? 'tie' : 'fail',
      verdict, promote, rationale, edits: request.edits, comparison, receiptPath, digest,
      ...(promotionPr ? { promotionPr } : {}) })}\n`);
    return { receipt, receiptPath };
  };
  const emptyComparison: ArgVariantAbComparison = { runs: 0, passA: 0, passB: 0, bNewFailures: [], throughputBefore: 0,
    throughputAfter: 0, throughputRatio: null, tieBand: policy.tieBand, minThroughputRatio: policy.minThroughputRatio };
  if (request.trials.length < policy.minTrials || request.trials.length > policy.maxTrials ||
      new Set(request.trials).size !== request.trials.length || !request.trials.every(s => Number.isSafeInteger(s) && s > 0))
    return record([], [], emptyComparison, 'invalid', false, `Trials must be ${policy.minTrials}..${policy.maxTrials} unique positive integers`);
  if (request.edits.length === 0 || request.edits.length > argAdjustmentPolicy().maxAddedNodes)
    return record([], [], emptyComparison, 'invalid', false, 'ARG variant A/B edits empty or over node budget');
  let adjusted: GraphTemplateSpec;
  try { adjusted = withArgNodeAdjustments(request.baselineGraph ?? parsed.template, request.edits); }
  catch (error) { return record([], [], emptyComparison, 'invalid', false, error instanceof Error ? error.message : String(error)); }
  const runDir = join(abRoot, abId), candidateDir = join(runDir, 'candidate'), candidatePath = join(candidateDir, 'graph.yaml');
  mkdirSync(candidateDir, { recursive: true });
  writeFileSync(candidatePath, materializeCandidateYaml(sourceYaml, request.targetGraphPath, adjusted, request.edits));
  const siblingRecipes = join(dirname(request.targetGraphPath), 'recipes.yaml');
  if (existsSync(siblingRecipes)) copyFileSync(siblingRecipes, join(candidateDir, 'recipes.yaml'));
  else writeFileSync(join(candidateDir, 'recipes.yaml'), '{}\n');
  let baselinePath = request.targetGraphPath;
  if (request.baselineGraph) {
    const baselineDir = join(runDir, 'baseline');
    mkdirSync(baselineDir, { recursive: true });
    baselinePath = join(baselineDir, 'graph.yaml');
    writeFileSync(baselinePath, materializeCandidateYaml(sourceYaml, request.targetGraphPath, request.baselineGraph, []));
    copyFileSync(join(candidateDir, 'recipes.yaml'), join(baselineDir, 'recipes.yaml'));
  }
  const baseline: ArgVariantTrialResult[] = [], candidate: ArgVariantTrialResult[] = [];
  for (const seed of request.trials) {
    baseline.push(await runOneTrial(baselinePath, 'a', seed, join(runDir, `trial-${seed}`, 'a'), policy.trialTimeoutMs, request.createTrialHandlers));
    candidate.push(await runOneTrial(candidatePath, 'b', seed, join(runDir, `trial-${seed}`, 'b'), policy.trialTimeoutMs, request.createTrialHandlers));
  }
  const { comparison, verdict, promote, rationale } = compareArgVariantRuns(baseline, candidate, policy, graphId);
  const promotionPr = promote
    ? createTemplatePromotionPr({
        abId,
        runDir,
        targetGraphPath: request.targetGraphPath,
        sourceYaml,
        currentTemplate: parsed.template,
        adjusted,
        edits: request.edits,
        comparison,
        rationale,
        port: request.promotionPr,
      })
    : undefined;
  return record(baseline, candidate, comparison, verdict, promote, rationale, promotionPr);
}
