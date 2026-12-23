import { copyFileSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveAlwaysRatchetTests } from '../../../../scripts/ratchets/always-ratchets.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-47926-PROOF',
  title: 'Always ratchets runs the release gate and rejects a broken bundle',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const root = join(ctx.universeRoot, `release-ratchet-${ctx.seed}-${ctx.engine}`);
    const files = [...resolveAlwaysRatchetTests(repo), 'scripts/ratchets/always-ratchets.ts',
      'graphs/policies/always-ratchets.yaml', 'graphs/policies/pregate-light.yaml',
      'scripts/release-build.ts', 'scripts/lib/pack-pwa-output.ts',
      'apps/pwa/scripts/publish-static-generation.ts', 'package.json'];
    for (const file of files) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      copyFileSync(join(repo, file), join(root, file));
    }
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src/index.ts'), "require('./broken-release');\n");
    writeFileSync(join(root, 'src/broken-release.ts'), 'await Promise.resolve();\n');
    // Use the production stage and resolver; narrow its selected list to this
    // finding's test for focused testing, but never add a test it did not select.
    const python = `import importlib.util, subprocess, sys
spec = importlib.util.spec_from_file_location('pregate', sys.argv[1])
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
root, bun = sys.argv[2:]
binding = {'guardPrefix': [], 'guard': bun}
def run(name, command, work, env, heavy=False):
    target = 'scripts/ratchets/release-build-gate.test.ts'
    if name != 'rules-and-ratchets' or target not in command:
        raise RuntimeError('release gate not selected by pregate')
    focused = command[:3] + [target]
    result = subprocess.run(focused, cwd=work, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=180)
    print(result.stdout, flush=True)
    if result.returncode != 0:
        raise RuntimeError('rules-and-ratchets_RED')
try:
    p.run_always_ratchets_stage(run, binding, root, dict(__import__('os').environ), {})
except Exception as exc:
    print('STAGE_ERROR:', str(exc), flush=True)
    sys.exit(1)
`;
    const invoke = () => spawnSync('python3', ['-c', python, join(repo, 'seat-state/RES/tools/pregate.py'), root, process.execPath], { encoding: 'utf8', timeout: 210_000 });
    const broken = invoke();
    const output = broken.stdout + broken.stderr;
    const rejected = broken.status === 1 && output.includes('rules-and-ratchets_RED') && output.includes('installed checkout passes the release and port gates') && output.includes('release land gate failed: bun build src/index.ts') && /top-level await/i.test(output);
    unlinkSync(join(root, 'graphs/policies/always-ratchets.yaml'));
    const missing = invoke();
    const missingOutput = missing.stdout + missing.stderr;
    const unmeasured = missing.status === 1 && missingOutput.includes('ALWAYS_RATCHETS_POLICY_MISSING');
    ctx.recorder.event('release-ratchet.process', { status: broken.status, output, missingStatus: missing.status, missingOutput });
    return rejected && unmeasured ? { ok: true } : { ok: false, diff: `release rejection=${rejected}, missing policy refusal=${unmeasured}; output=${output}; missing=${missingOutput}` };
  },
}];
