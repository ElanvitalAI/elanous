// The desk checks a changed policy against scenes on a small, separate board.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

const repoRoot = resolve(import.meta.dir, '../../../..');
const id = 'A-CHANGED-POLICY-RUNS-ITS-SCENES';

export function checkPolicyScenes(root: string): string[] {
  const failures: string[] = [];
  const want = (label: string, ok: boolean, got: unknown) => { if (!ok) failures.push(`${label}: ${JSON.stringify(got)}`); };
  for (const kind of ['new-red', 'overflow', 'base-red', 'unrelated', 'bun-new-red', 'bun-base-red', 'silent'] as const) {
    const repo = join(root, kind); mkdirSync(repo, { recursive: true });
    const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', timeout: 90_000, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
    const git = (...args: string[]) => { const r = run('git', args); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    const put = (path: string, body: string) => { const at = join(repo, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, body); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'Scene'); git('config', 'user.email', 'scene@invalid');
    for (const file of ['scripts/ratchets/path-required-scenes.ts', 'scripts/ratchets/always-ratchets.ts']) put(file, readFileSync(join(repoRoot, file), 'utf8'));
    mkdirSync(join(repo, 'node_modules'), { recursive: true });
    symlinkSync(resolve(repoRoot, 'node_modules/yaml'), join(repo, 'node_modules/yaml'));
    mkdirSync(join(repo, 'src'), { recursive: true });
    symlinkSync(resolve(repoRoot, 'src/instance'), join(repo, 'src/instance'));
    put('graphs/policies/path-required-scenes.yaml', JSON.stringify({ schema: 1, policy_scenes: { max_scenes: 12, timeout_sec: 60 }, rules: [{ id: 'ordinary', paths: ['graphs/policies/'], scenes: ['src/ordinary.test.ts'] }] }));
    put('src/ordinary.test.ts', "import { test, expect } from 'bun:test'; test('ordinary', () => expect(1).toBe(1));\n");
    put('scripts/ci-typecheck-changed.ts', 'process.exit(0);\n');
    const entries: string[] = [];
    for (let i = 0; i < (kind.startsWith('bun-') ? 0 : kind === 'overflow' ? 14 : 1); i++) {
      const name = `SCENE-${String(i).padStart(2, '0')}`;
      const module = `src/ux-sim/sim-world/land/${name}.ts`;
      put(module, '// graphs/policies/demo.yaml\n');
      entries.push(`  - id: ${name}\n    module: ${module}`);
    }
    put('src/ux-sim/sim-world/land/shared-parts.ts', '// graphs/policies/demo.yaml, and no pack names this file\n');
    put('src/ux-sim/worlds/packs/land/scenes.yaml', `schema: 1\nworld: land\nscenarios:\n${entries.join('\n')}\n`);
    // The external SimKit device answers with a receipt; the selection and comparison are the desk's own.
    put('bin/elanous.mjs', `import { readFileSync } from 'node:fs';\nconst ref = process.argv[4], value = readFileSync('graphs/policies/demo.yaml','utf8');\nif (value.includes('no-answer')) process.exit(1);\nconst red = ref.endsWith('SCENE-00') && (value.includes('break') || value.includes('already-red'));\nconst runs = [{ scene: ref.split('/')[1], seed: 1, ok: !red, firstDiff: red ? 'the policy broke the scene' : null }];\nconsole.log(JSON.stringify({schema:'simkit-receipt@1',runs,totals:{pass:red?0:1,failures:red?1:0},verdict:red?'red':'green'})); process.exit(red?1:0);\n`);
    if (kind.startsWith('bun-')) put('src/ux-sim/sim-world/land/policy.test.ts', "import { test, expect } from 'bun:test'; import { readFileSync } from 'node:fs'; test('policy scene', () => expect(readFileSync('graphs/policies/demo.yaml', 'utf8')).not.toMatch(/break|already-red/));\n");
    put('graphs/policies/demo.yaml', kind === 'base-red' || kind === 'bun-base-red' ? 'already-red\n' : 'safe\n');
    git('add', '.'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    if (kind === 'unrelated') put('docs/change.md', 'changed\n');
    else put('graphs/policies/demo.yaml', kind === 'silent' ? 'no-answer\n' : kind === 'new-red' || kind === 'bun-new-red' ? 'break\n' : kind === 'base-red' || kind === 'bun-base-red' ? 'already-red\n# change\n' : 'safe\n# change\n');
    git('add', '.'); git('commit', '-qm', 'change');
    const result = run(process.execPath, ['-e', buildPregateLightScript(null)]);
    const match = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(result.stdout);
    if (!match) { failures.push(`${kind}: no desk answer ${result.stderr.slice(-500)}`); continue; }
    const answer = JSON.parse(match[1]!);
    const report = answer.policySceneReport;
    if (kind === 'new-red') want(kind, answer.failure === 'policy-scenes' && report?.results?.some((r: any) => r.ref === 'land/SCENE-00' && r.outcome === 'red'), answer);
    if (kind === 'silent') want(kind, !answer.failure && report?.unmeasured?.join() === 'land/SCENE-00', answer);
    if (kind === 'overflow') want(kind, report?.selected?.length === 12 && report?.results?.length === 12 && report?.omittedCount === 2 && report?.omitted?.join(',') === 'src/ux-sim/sim-world/land/SCENE-12.ts,src/ux-sim/sim-world/land/SCENE-13.ts', answer);
    if (kind === 'base-red') want(kind, !answer.failure && report?.results?.some((r: any) => r.ref === 'land/SCENE-00' && r.outcome === 'preexisting'), answer);
    if (kind === 'unrelated') want(kind, !answer.failure && answer.requiredScenes?.length === 0 && report?.selected?.length === 0, answer);
    if (kind === 'bun-new-red') want(kind, answer.failure === 'policy-scenes' && report?.results?.some((r: any) => r.ref.endsWith('/policy.test.ts') && r.outcome === 'red'), answer);
    if (kind === 'bun-base-red') want(kind, !answer.failure && report?.results?.some((r: any) => r.ref.endsWith('/policy.test.ts') && r.outcome === 'preexisting'), answer);
  }
  return failures;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A changed policy runs its scenes before it lands',
  async run(ctx) {
    const failures = checkPolicyScenes(join(ctx.universeRoot, id));
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
