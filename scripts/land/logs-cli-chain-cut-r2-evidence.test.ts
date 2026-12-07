import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

type EditDisposition = 'allowed' | 'outside-allowlist' | 'excluded';

interface Evidence {
  baseSha: string;
  graph: string;
  why: string[];
  remainingSccEdges: string[];
  allowedPaths: string[];
  proposals: { path: string; disposition: EditDisposition }[];
}

const target = 'src/cli/logs-cli.ts';
const evidenceFile = 'scripts/land/logs-cli-chain-cut-r2-evidence.json';
const allowedPaths = [evidenceFile, 'scripts/land/logs-cli-chain-cut-r2-evidence.test.ts'];
const excluded = 'src/llm.ts';
const baseline = '8018f0ac5f07fb39e2f1815e4c7cc42bf6fd72c1';

function readEvidence(): Evidence {
  return JSON.parse(readFileSync(new URL('./logs-cli-chain-cut-r2-evidence.json', import.meta.url), 'utf8'));
}

function normalizeGraphOutput(stdout: string): string[] {
  return stdout.trimEnd().split('\n').map((line) => line.replace(/ buildMs=\d+ closureMs=\d+ /, ' '));
}

test('the R2-1 packet records the original baseline and classifies the proposed edit surface', () => {
  const evidence = readEvidence();
  expect(evidence.baseSha).toBe(baseline);
  expect(evidence.graph).toBe(
    'TSC_GRAPH files=8772 edges=34015 sccs=7264 largestScc=1367 closure p50=73 p75=3718 mean=1528 p90=3721 max=5717',
  );
  expect(evidence.why[0]).toBe(evidence.graph);
  expect(evidence.why[1]).toBe(`TSC_WHY ${target} closure=3718 inLargestScc=true fanIn=26 fanOut=30`);
  const edges = evidence.why.slice(2);
  expect(edges).toHaveLength(30);
  const remaining = edges.flatMap((line) => {
    const match = /^TSC_WHY_EDGE src\/cli\/logs-cli\.ts → (\S+) closure=3718 inLargestScc=true$/.exec(line);
    return match ? [match[1]!] : [];
  });
  expect(remaining).toHaveLength(11);
  expect(evidence.remainingSccEdges).toEqual(remaining);
  expect(evidence.allowedPaths).toEqual(allowedPaths);
  expect(evidence.proposals.map(({ path }) => path)).toEqual([...allowedPaths, target, ...remaining, excluded]);
  for (const { path, disposition } of evidence.proposals) {
    const expected = path === excluded ? 'excluded' : allowedPaths.includes(path) ? 'allowed' : 'outside-allowlist';
    expect(disposition).toBe(expected);
  }
});

// Explicit audit of a pinned checkout so future edits to main never invalidate this historical receipt.
const replayTree = process.env.ELN_LOGS_CLI_R2_REPLAY_TREE;
test.skipIf(!replayTree)('both read-only graph commands reproduce the complete pinned receipt', () => {
  const evidence = readEvidence();
  const cwd = replayTree!;
  const git = (...args: string[]) => execFileSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8' }).trim();
  const graph = (...args: string[]) => normalizeGraphOutput(execFileSync(
    process.execPath, ['scripts/land/tsc-radius.ts', 'graph', ...args], { cwd, encoding: 'utf8' },
  ));

  expect(git('rev-parse', 'HEAD')).toBe(baseline);
  expect(git('status', '--porcelain', '--untracked-files=no')).toBe('');
  expect(graph()).toEqual([evidence.graph]);
  expect(graph('--why', target)).toEqual(evidence.why);
  expect(git('status', '--porcelain', '--untracked-files=no')).toBe('');
}, 180_000);
