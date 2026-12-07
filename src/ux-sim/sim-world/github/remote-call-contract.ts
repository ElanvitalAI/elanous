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
    // Execute only pregate's output function, PR lookup expression, and top-level exception handler.
    // The gh subprocess is replaced with a deterministic quota failure; no pregate or network runs.
    const python = `
import ast, json, subprocess, sys
from pathlib import Path
source = Path(sys.argv[1]).read_text()
tree = ast.parse(source)
output = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'output')
main = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'main')
lookup = next(n for n in ast.walk(main) if isinstance(n, ast.Assign) and ast.unparse(n.value).startswith("json.loads(output(['gh', 'pr', 'view', target"))
guard = next(n for n in tree.body if isinstance(n, ast.If) and ast.unparse(n.test) == "__name__ == '__main__'")
class PregateSignalled(Exception): pass
_GUARD = None
def quota(args, **kwargs):
    assert args[:4] == ['gh', 'pr', 'view', '43058']
    raise subprocess.CalledProcessError(1, args, stderr='API rate limit exceeded for GitHub REST core')
subprocess.check_output = quota
exec(compile(ast.Module(body=[output], type_ignores=[]), sys.argv[1], 'exec'))
def main():
    exec(compile(ast.Module(body=[lookup], type_ignores=[]), sys.argv[1], 'exec'), globals(), {'target': '43058'})
exec(compile(ast.Module(body=[guard], type_ignores=[]), sys.argv[1], 'exec'), dict(globals(), __name__='__main__'))
`;
    const quota = spawnSync('python3', ['-c', python, resolve(sourceRoot, '../seat-state/RES/tools/pregate.py')], { encoding: 'utf8' });
    recorder.event('github.pregate.quota', { exit: quota.status, stderr: quota.stderr.trim() });
    if (quota.status !== 2 || quota.stderr.trim() !== '{"status": "INPUT_OR_TRANSPORT_RED", "reason": "CalledProcessError"}') {
      return { ok: false, diff: `quota: exit=${quota.status} stderr=${quota.stderr.trim()}` };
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
