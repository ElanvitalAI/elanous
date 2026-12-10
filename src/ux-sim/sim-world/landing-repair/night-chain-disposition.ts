// LAND-REPAIR-41102-1 — Main intent comparison prevents a redundant repair push.
// Evaluates whether fetched `origin/main` already implements PR #41102's night-chain intent (`loop.emits` + event-chained
// `nightly-condense.yaml` + `docops.yaml`) before merging `origin/main` on a conflicting repair branch.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

export type NightChainDispositionKind = 'superseded' | 'repair-required';

export interface NightChainMainSnapshot {
  readonly mainSha: string;
  readonly nightlyCondenseYaml: string;
  readonly hasDocopsGraph: boolean;
  readonly hasGraphYamlEmitsSupport: boolean;
  readonly mergeConflicts: readonly string[];
}

export interface NightChainDispositionResult {
  readonly prNumber: number;
  readonly disposition: NightChainDispositionKind;
  readonly mainSha: string;
  readonly pushRequired: boolean;
  readonly startMerge: boolean;
  readonly comment: string | null;
  readonly conflicts: readonly string[];
  readonly reasons: readonly string[];
}

export function evaluateNightChainDisposition(snapshot: NightChainMainSnapshot): NightChainDispositionResult {
  const parsed = parseGraphTemplateYaml(snapshot.nightlyCondenseYaml, 'graphs/context/nightly-condense.yaml');
  const rawDoc = parseYaml(snapshot.nightlyCondenseYaml) as {
    readonly loop?: { readonly emits?: readonly string[]; readonly trigger?: { readonly events?: readonly string[] } };
    readonly triggers?: { readonly event?: { readonly on?: string } };
  } | null;
  const events = parsed.template?.loop?.trigger?.events ?? rawDoc?.loop?.trigger?.events ?? [];
  const rawTriggersEvent = rawDoc?.triggers?.event?.on;
  const hasEventChain = events.includes('memory.lifecycle.done') || rawTriggersEvent === 'memory.lifecycle.done';
  const emits = (parsed.template?.loop as { readonly emits?: readonly string[] } | undefined)?.emits ?? rawDoc?.loop?.emits ?? [];
  const hasEmitsInYaml = emits.includes('context.condensed');

  const reasons: string[] = [];
  if (!hasEventChain) reasons.push('nightly-condense.yaml still lacks memory.lifecycle.done trigger');
  if (!hasEmitsInYaml) reasons.push('nightly-condense.yaml lacks emits context.condensed');
  if (!snapshot.hasDocopsGraph) reasons.push('graphs/context/docops.yaml absent on main');
  if (!snapshot.hasGraphYamlEmitsSupport) reasons.push('src/self-implement/graph-yaml.ts lacks loop.emits schema');

  if (reasons.length === 0) {
    return {
      prNumber: 41102,
      disposition: 'superseded',
      mainSha: snapshot.mainSha,
      pushRequired: false,
      startMerge: false,
      comment: `Superseded by origin/main@${snapshot.mainSha}: night-chain trigger/emits and docops.yaml are already implemented on main; closing without a redundant repair push.`,
      conflicts: [],
      reasons: ['night-chain intent already present on main'],
    };
  }

  return {
    prNumber: 41102,
    disposition: 'repair-required',
    mainSha: snapshot.mainSha,
    pushRequired: true,
    startMerge: true,
    comment: null,
    conflicts: [...snapshot.mergeConflicts],
    reasons,
  };
}

function runGit(cwd: string, ...args: string[]): { readonly status: number; readonly stdout: string } {
  try {
    const stdout = execFileSync(
      'git',
      ['-c', 'user.name=sim-hand', '-c', 'user.email=sim@example.test', '-c', 'commit.gpgsign=false', ...args],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return { status: 0, stdout: stdout.trim() };
  } catch (err) {
    const out = err as { readonly status?: number; readonly stdout?: string };
    return { status: out.status ?? 1, stdout: (out.stdout ?? '').trim() };
  }
}

export function probeMergeTreeConflicts(repoDir: string, baseRef: string, headRef: string): readonly string[] {
  const res = runGit(repoDir, 'merge-tree', '--write-tree', baseRef, headRef);
  if (res.status === 0) return [];
  const conflicts = new Set<string>();
  for (const line of res.stdout.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab > 0 && /^\d{6}\s+[0-9a-f]+\s+[123]$/.test(line.slice(0, tab))) {
      conflicts.add(line.slice(tab + 1).trim());
    }
  }
  return [...conflicts].sort();
}

const NIGHTLY_CONDENSE_CRON = [
  'graph_id: nightly-condense',
  'version: 1',
  'loop:',
  '  title: Nightly context condensation',
  '  root: 조율자',
  '  trigger:',
  "    cron: '0 1 * * *'",
  'entry_node: collect',
  'terminal_nodes: [done, failed]',
  'nodes:',
  "  - { node_id: collect, kind: agent, recipe: 'cmd:collect', max_visits: 1 }",
  '  - { node_id: done, kind: gate, max_visits: 1 }',
  '  - { node_id: failed, kind: gate, max_visits: 1 }',
  'edges:',
  '  - { from: collect, on: outcome, map: { ok: done, fail: failed } }',
  '',
].join('\n');

const NIGHTLY_CONDENSE_CHAINED = [
  'graph_id: nightly-condense',
  'version: 1',
  'loop:',
  '  title: Nightly context condensation',
  '  root: 조율자',
  '  trigger:',
  '    events: [memory.lifecycle.done]',
  '  emits: [context.condensed]',
  'entry_node: collect',
  'terminal_nodes: [done, failed]',
  'nodes:',
  "  - { node_id: collect, kind: agent, recipe: 'cmd:collect', max_visits: 1 }",
  '  - { node_id: done, kind: gate, max_visits: 1 }',
  '  - { node_id: failed, kind: gate, max_visits: 1 }',
  'edges:',
  '  - { from: collect, on: outcome, map: { ok: done, fail: failed } }',
  '',
].join('\n');

function writeRepoFile(repo: string, rel: string, content: string): void {
  const full = join(repo, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'NIGHT-CHAIN-DISPOSITION',
    title: 'Main intent comparison prevents a redundant repair push',
    async run(ctx) {
      const baseDir = ctx.universeRoot || tmpdir();
      mkdirSync(baseDir, { recursive: true });
      const repo = mkdtempSync(join(baseDir, 'night-chain-disp-'));
      try {
        runGit(repo, 'init', '-q', '-b', 'main');
        writeRepoFile(repo, 'graphs/context/nightly-condense.yaml', NIGHTLY_CONDENSE_CRON);
        writeRepoFile(
          repo,
          'src/graph-runner/runner/handler-call.ts',
          "export type Recipe = { command: string };\nexport const kind = 'base';\n",
        );
        runGit(repo, 'add', '.');
        runGit(repo, 'commit', '-q', '-m', 'base');

        runGit(repo, 'checkout', '-q', '-b', 'pr-41102');
        writeRepoFile(repo, 'graphs/context/nightly-condense.yaml', NIGHTLY_CONDENSE_CHAINED);
        writeRepoFile(
          repo,
          'src/graph-runner/runner/handler-call.ts',
          "type HandlerRecipe = { handler: string };\nexport type Recipe = { command: string } | HandlerRecipe;\nexport const kind = 'pr';\n",
        );
        runGit(repo, 'add', '.');
        runGit(repo, 'commit', '-q', '-m', 'pr-41102');
        const prSha = runGit(repo, 'rev-parse', 'HEAD').stdout;

        runGit(repo, 'checkout', '-q', 'main');
        writeRepoFile(
          repo,
          'src/graph-runner/runner/handler-call.ts',
          "export type HandlerRecipe = { handler: string };\nexport type Recipe = { command: string } | HandlerRecipe;\nexport const kind = 'main';\n",
        );
        runGit(repo, 'add', '.');
        runGit(repo, 'commit', '-q', '-m', 'main-handler-recipe');
        const unimplementedMainSha = runGit(repo, 'rev-parse', 'HEAD').stdout;

        const conflicts = probeMergeTreeConflicts(repo, unimplementedMainSha, prSha);
        const repairRequired = evaluateNightChainDisposition({
          mainSha: unimplementedMainSha,
          nightlyCondenseYaml: NIGHTLY_CONDENSE_CRON,
          hasDocopsGraph: false,
          hasGraphYamlEmitsSupport: false,
          mergeConflicts: conflicts,
        });

        writeRepoFile(repo, 'graphs/context/nightly-condense.yaml', NIGHTLY_CONDENSE_CHAINED);
        runGit(repo, 'add', '.');
        runGit(repo, 'commit', '-q', '-m', 'main-landed-night-chain');
        const supersededMainSha = runGit(repo, 'rev-parse', 'HEAD').stdout;

        const superseded = evaluateNightChainDisposition({
          mainSha: supersededMainSha,
          nightlyCondenseYaml: NIGHTLY_CONDENSE_CHAINED,
          hasDocopsGraph: true,
          hasGraphYamlEmitsSupport: true,
          mergeConflicts: conflicts,
        });

        ctx.recorder.event('night-chain.disposition.repair-required', {
          disposition: repairRequired.disposition,
          startMerge: repairRequired.startMerge,
          conflicts: repairRequired.conflicts,
        });
        ctx.recorder.event('night-chain.disposition.superseded', {
          disposition: superseded.disposition,
          pushRequired: superseded.pushRequired,
          hasMainShaCitation: superseded.comment?.includes(supersededMainSha) ?? false,
        });
        ctx.recorder.event(SIMKIT_METRIC_EVENT, {
          tasks: 2,
          completed: 2,
          hints: 0,
          calls: 2,
          costUsd: 0,
          timeMs: 1,
        });

        const checks: string[] = [];
        if (repairRequired.disposition !== 'repair-required') checks.push(`expected repair-required, got ${repairRequired.disposition}`);
        if (!repairRequired.startMerge || !repairRequired.pushRequired) checks.push('expected startMerge=true and pushRequired=true');
        if (repairRequired.conflicts.join(',') !== 'src/graph-runner/runner/handler-call.ts') {
          checks.push(`expected handler-call.ts conflict, got ${repairRequired.conflicts.join(',')}`);
        }
        if (superseded.disposition !== 'superseded') checks.push(`expected superseded, got ${superseded.disposition}`);
        if (superseded.pushRequired || superseded.startMerge) checks.push('superseded disposition must prevent push and merge');
        if (!superseded.comment?.includes(supersededMainSha)) checks.push('superseded comment must cite implementing main SHA');

        if (checks.length > 0) {
          const msg = checks.join('; ');
          return { ok: false, diff: msg, reason: msg };
        }
        return { ok: true, diff: null, reason: 'main intent comparison gates repair vs superseded cleanly' };
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    },
  },
];
