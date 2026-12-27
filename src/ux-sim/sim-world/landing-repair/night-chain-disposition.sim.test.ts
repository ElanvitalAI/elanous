import { afterEach, describe, expect, test } from 'bun:test';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { evaluateNightChainDisposition, probeMergeTreeConflicts } from './night-chain-disposition.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const tempDirs: string[] = [];

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('LAND-REPAIR-41102-1 night-chain disposition', () => {
  test('current checkout nightly-condense.yaml and graph-yaml.ts evaluate as repair-required against PR #41102 intent', () => {
    const nightlyYaml = oldFormText(readFileSync(join(REPO_ROOT, 'graphs/context/nightly-condense.yaml'), 'utf8'), join(REPO_ROOT, 'graphs/context/nightly-condense.yaml'));
    const mainSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    const emitsProbe = parseGraphTemplateYaml(
      `${nightlyYaml}\n`.replace('  trigger:', '  emits: [context.condensed]\n  trigger:'),
      'probe',
    );
    const parsedEmits = (emitsProbe.template?.loop as { readonly emits?: readonly string[] } | undefined)?.emits;

    const result = evaluateNightChainDisposition({
      mainSha,
      nightlyCondenseYaml: nightlyYaml,
      hasDocopsGraph: existsSync(join(REPO_ROOT, 'graphs/context/docops.yaml')),
      hasGraphYamlEmitsSupport: Array.isArray(parsedEmits) && parsedEmits.includes('context.condensed'),
      mergeConflicts: ['src/graph-runner/runner/handler-call.ts'],
    });

    expect(result.disposition).toBe('repair-required');
    expect(result.pushRequired).toBe(true);
    expect(result.startMerge).toBe(true);
    expect(result.comment).toBeNull();
    expect(result.conflicts).toEqual(['src/graph-runner/runner/handler-call.ts']);
    expect(result.reasons).toEqual([
      'nightly-condense.yaml still lacks memory.lifecycle.done trigger',
      'nightly-condense.yaml lacks emits context.condensed',
      'graphs/context/docops.yaml absent on main',
      'src/self-implement/graph-yaml.ts lacks loop.emits schema',
    ]);
  });

  test('superseded disposition cites implementing main SHA and disables push/merge', () => {
    const repo = scratch('night-chain-superseded-');
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    mkdirSync(join(repo, 'graphs/context'), { recursive: true });
    writeFileSync(
      join(repo, 'graphs/context/nightly-condense.yaml'),
      [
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
      ].join('\n'),
      'utf8',
    );
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=sim-hand', '-c', 'user.email=sim@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'landed'], { cwd: repo });
    const mainSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();

    expect(probeMergeTreeConflicts(repo, mainSha, mainSha)).toEqual([]);
    const result = evaluateNightChainDisposition({
      mainSha,
      nightlyCondenseYaml: oldFormText(readFileSync(join(repo, 'graphs/context/nightly-condense.yaml'), 'utf8'), join(repo, 'graphs/context/nightly-condense.yaml')),
      hasDocopsGraph: true,
      hasGraphYamlEmitsSupport: true,
      mergeConflicts: [],
    });

    expect(result.disposition).toBe('superseded');
    expect(result.pushRequired).toBe(false);
    expect(result.startMerge).toBe(false);
    expect(result.comment).toContain(mainSha);
  });

  test('SimKit scene landing-repair/NIGHT-CHAIN-DISPOSITION passes in isolated kernel run', async () => {
    const stateRoot = scratch('night-chain-sim-state-');
    const summary = await runSimWorlds({
      worldId: 'landing-repair',
      seed: 1,
      engine: 'legacy',
      only: 'NIGHT-CHAIN-DISPOSITION',
      expectBaseFile: null,
      stateRoot,
      runId: 'night-chain-disposition-unit',
      isolate: 'inline',
    });

    expect(summary.ok).toBe(true);
    expect(summary.counts.pass).toBe(1);
    expect(summary.scenarios[0]?.verdict).toBe('pass');
  });
});
