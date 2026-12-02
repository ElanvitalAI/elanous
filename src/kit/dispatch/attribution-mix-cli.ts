// kit/dispatch/attribution-mix-cli — HAND-MIX-FROM-ATTRIBUTION: the one command that turns landing fingerprints into the
// hand × difficulty table and (with --write) the `mix.weights` lines of graphs/policies/dispatch.yaml. Read-only by default.
//
//   bun src/kit/dispatch/attribution-mix-cli.ts --repo <git dir> [--ref origin/main] [--limit 500] [--since 2026-11-01]
//       [--registry <seat-state>/seat-registry.json] [--local-host local] [--review-findings pr-counts.json]
//       [--pr-heads prs.json] [--policy graphs/policies/dispatch.yaml] [--write] [--json]
//   --pr-heads = a saved `gh pr list --state merged --json number,headRefName` (the seat lives in the branch prefix · this
//   command makes 0 network calls).
//
// 세 얼굴: 관측 = the Markdown table (or --json) on stdout · 판단 근거 = git log fingerprints ⊕ seat registry rows ⊕ dispatch.yaml
//          mix policy · 수복과 인계 = --write changes only mix.weights and re-validates the file; an invalid result is refused.
import { readFileSync, writeFileSync } from 'node:fs';
import { readSeatRegistry } from '../../loops/seat-registry.js';
import {
  buildHandDifficultyTable, collectGitAttribution, computeMixWeights, enrichFromSeatRegistry, formatHandDifficultyMarkdown,
  renderUpdatedDispatchYaml, type HandDifficultyTable, type MixComputation, type SeatFingerprintRow,
} from './attribution-mix.js';
import { dispatchPolicyPath, loadDispatchPolicy } from './index.js';

export interface HandMixRunOpts {
  readonly repo: string;
  readonly ref?: string;
  readonly limit?: number;
  readonly since?: string;
  readonly registryPath?: string;
  readonly localHost?: string;
  readonly reviewFindingsPath?: string;
  readonly prHeadsPath?: string;
  readonly policyPath?: string;
  readonly write?: boolean;
}

export interface HandMixRun {
  readonly records: number;
  readonly enrichedFromRegistry: number;
  readonly registry: 'ready' | 'absent' | 'invalid' | 'not-given';
  readonly table: HandDifficultyTable;
  readonly computed: MixComputation;
  readonly markdown: string;
  readonly written: boolean;
}

function readReviewFindings(path: string): Record<number, number> {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${path}: expected {"<pr>": <count>}`);
  const out: Record<number, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    const pr = Number(k);
    if (!Number.isInteger(pr) || pr <= 0 || typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`${path}: bad entry ${k}`);
    out[pr] = v;
  }
  return out;
}

function readPrHeads(path: string): Record<number, string> {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  const rows = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.entries(raw).map(([number, headRefName]) => ({ number, headRefName })) : null;
  if (!rows) throw new Error(`${path}: expected [{number, headRefName}] or {"<pr>": "<branch>"}`);
  const out: Record<number, string> = {};
  for (const row of rows as Array<{ number?: unknown; headRefName?: unknown }>) {
    const pr = Number(row?.number);
    if (!Number.isInteger(pr) || pr <= 0 || typeof row.headRefName !== 'string') throw new Error(`${path}: bad row ${JSON.stringify(row)}`);
    out[pr] = row.headRefName;
  }
  return out;
}

export function runHandMix(opts: HandMixRunOpts): HandMixRun {
  const policyPath = opts.policyPath ?? dispatchPolicyPath();
  const { policy, errors } = loadDispatchPolicy(policyPath);
  if (!policy) throw new Error(`dispatch.yaml refused: ${errors.join('; ')}`);

  const collected = collectGitAttribution(opts.repo, {
    ...(opts.ref ? { ref: opts.ref } : {}),
    ...(opts.limit ? { limit: opts.limit } : {}),
    ...(opts.since ? { since: opts.since } : {}),
    ...(opts.reviewFindingsPath ? { reviewFindingsByPr: readReviewFindings(opts.reviewFindingsPath) } : {}),
  });

  let registry: HandMixRun['registry'] = 'not-given';
  let records = collected;
  if (opts.registryPath) {
    const read = readSeatRegistry(opts.registryPath);
    registry = read.status;
    // A registry that was asked for and cannot be read is an error, not a quieter table (every seat-only row would drop out).
    if (read.status !== 'ready') throw new Error(`seat registry ${opts.registryPath}: ${read.status === 'invalid' ? read.reason : 'absent'}`);
    const prHeads = opts.prHeadsPath ? readPrHeads(opts.prHeadsPath) : undefined;
    if (read.status === 'ready') records = enrichFromSeatRegistry(collected, read.registry.seats as readonly SeatFingerprintRow[], prHeads ? { prHeads } : {});
  }
  const enrichedFromRegistry = records.filter((r, i) => r !== collected[i]).length;

  const table = buildHandDifficultyTable(records, policy, { localHost: opts.localHost ?? 'local' });
  const computed = computeMixWeights(table, policy);
  const markdown = formatHandDifficultyMarkdown(table, computed);

  let written = false;
  if (opts.write && computed.changed) {
    const updated = renderUpdatedDispatchYaml(readFileSync(policyPath, 'utf8'), computed.weights);
    writeFileSync(policyPath, updated.yaml);
    written = true;
  }
  return { records: records.length, enrichedFromRegistry, registry, table, computed, markdown, written };
}

function parseArgs(argv: readonly string[]): HandMixRunOpts & { json: boolean } {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--write' || a === '--json') { out[a.slice(2)] = true; continue; }
    if (!a.startsWith('--') || argv[i + 1] === undefined) throw new Error(`unknown argument ${a}`);
    out[a.slice(2)] = argv[++i]!;
  }
  if (typeof out.repo !== 'string') throw new Error('--repo <git dir> is required');
  const limit = typeof out.limit === 'string' ? Number(out.limit) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) throw new Error('--limit must be a positive integer');
  const str = (k: string) => (typeof out[k] === 'string' ? out[k] as string : undefined);
  return {
    repo: out.repo,
    ...(str('ref') ? { ref: str('ref')! } : {}),
    ...(limit ? { limit } : {}),
    ...(str('since') ? { since: str('since')! } : {}),
    ...(str('registry') ? { registryPath: str('registry')! } : {}),
    ...(str('local-host') ? { localHost: str('local-host')! } : {}),
    ...(str('review-findings') ? { reviewFindingsPath: str('review-findings')! } : {}),
    ...(str('pr-heads') ? { prHeadsPath: str('pr-heads')! } : {}),
    ...(str('policy') ? { policyPath: str('policy')! } : {}),
    write: out.write === true,
    json: out.json === true,
  };
}

if (import.meta.main) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const run = runHandMix(args);
    if (args.json) {
      console.log(JSON.stringify({
        records: run.records, attributed: run.table.attributedRecords, unattributed: run.table.unattributedRecords,
        enrichedFromRegistry: run.enrichedFromRegistry, registry: run.registry,
        weights: run.computed.weights, changed: run.computed.changed, written: run.written,
        tiers: run.computed.tiers, rows: run.table.rows.filter(r => r.total > 0),
      }, null, 2));
    } else {
      console.log(`records ${run.records} · attributed ${run.table.attributedRecords} · unattributed ${run.table.unattributedRecords} · registry ${run.registry} (filled ${run.enrichedFromRegistry})`);
      console.log(run.markdown);
      console.log(run.computed.changed ? (run.written ? 'mix.weights written' : 'mix.weights would change (add --write)') : 'mix.weights unchanged');
    }
  } catch (error) {
    console.error(`hand-mix: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
