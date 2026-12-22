import { relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import { runGithubRemoteCall, type GithubRemoteCall } from '../../../github/remote-call.js';
import type { SimWorldScenario } from '../types.js';

const sourceRoot = resolve(import.meta.dir, '../../..');
const entrypoints = ['github/remote-call.ts', 'github/gh-governor.ts', 'self-implement/app-api-budget.ts'];

// Follow literal local imports, including type-only imports and re-exports.
function auditDependencies() {
  const worldPaths: string[][] = [];
  const visited = new Set<string>();
  function visit(file: string, chain: string[]): void {
    const path = relative(sourceRoot, file).split(sep).join('/');
    if (path.startsWith('ux-sim/')) {
      worldPaths.push([...chain, path]);
      return;
    }
    if (visited.has(file)) return;
    visited.add(file);
    const source = ts.sys.readFile(file);
    if (source === undefined) throw new Error(`Could not read ${path}`);
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const target = ts.resolveModuleName(fileName, file, { moduleResolution: ts.ModuleResolutionKind.Bundler }, ts.sys).resolvedModule;
      if (target) visit(target.resolvedFileName, [...chain, path]);
    }
  }
  for (const entry of entrypoints) visit(resolve(sourceRoot, entry), []);
  return { entrypoints, modulesChecked: visited.size, worldPaths };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAIN-CUT-UX-SIM-WORLD-3',
  title: 'GitHub remote calls preserve their outcomes without a simulation-world dependency',
  async run({ recorder }) {
    // Run the real PR lookup and launcher with the snapshot and GitHub process isolated.
    const python = `
import runpy, subprocess, sys
from unittest.mock import patch
module = runpy.run_path(sys.argv[1])
launcher = module['launcher_entry']
def quota(args, **kwargs):
    assert args[:4] == ['gh', 'pr', 'view', '43058']
    return subprocess.CompletedProcess(args, 1, '', sys.argv[2])
with patch.dict(launcher.__globals__, main=lambda: module['pr_info']('43058'), local_pr_info=lambda pr: None), patch.object(subprocess, 'run', quota):
    launcher()
`;
    for (const [kind, message, exit, status, reason] of [
      ['quota', 'API rate limit exceeded for GitHub REST core', 75, 'GITHUB_HOLD', 'github unavailable rc=1'],
      ['input', 'invalid request', 2, 'INPUT_OR_TRANSPORT_RED', 'CalledProcessError'],
    ] as const) {
      const result = spawnSync('python3', ['-c', python, resolve(sourceRoot, '../seat-state/RES/tools/pregate.py'), message], { encoding: 'utf8' });
      const stderr = result.stderr.trim();
      recorder.event(`github.pregate.${kind}`, { exit: result.status, stderr });
      if (result.status !== exit) return { ok: false, diff: `${kind}: exit=${result.status} stderr=${stderr}` };
      const report = JSON.parse(stderr);
      if (report.status !== status || report.reason !== reason || stderr.includes(message)) return { ok: false, diff: stderr };
    }
    const audit = auditDependencies();
    recorder.event('github.remote-call.dependencies', audit);
    const call: GithubRemoteCall = { kind: 'rest', caller: 'sim', route: 'synthetic-read', host: 'unmeasured' };
    const response = { status: 200 };
    const failure = new Error('Synthetic rate limit');
    const events: Record<string, unknown>[] = [];
    const emit = (category: string, event: string, data: Record<string, unknown>) => {
      events.push(data);
      recorder.event(`${category}.${event}`, { ...data, synthetic: true });
    };
    const result = await runGithubRemoteCall(call, async () => response, {
      now: () => 0, emit, status: ({ result }) => result?.status,
    });
    let rejectedWithOriginalError = false;
    try {
      await runGithubRemoteCall(call, async () => { throw failure; }, {
        now: () => 0, emit, status: ({ error }) => error === failure ? 429 : undefined,
      });
    } catch (error) {
      rejectedWithOriginalError = error === failure;
    }
    const outcomes = { returnedOriginalResponse: result === response, rejectedWithOriginalError };
    recorder.event('github.remote-call.outcomes', outcomes);
    if (audit.worldPaths.length) return { ok: false, diff: JSON.stringify(audit.worldPaths) };
    if (!outcomes.returnedOriginalResponse || !rejectedWithOriginalError || events.length !== 2 ||
      events[0]?.status !== 200 || events[0]?.ok !== true || events[1]?.status !== 429 || events[1]?.ok !== false) {
      return { ok: false, diff: JSON.stringify({ outcomes, events }) };
    }
    return { ok: true };
  },
}];
