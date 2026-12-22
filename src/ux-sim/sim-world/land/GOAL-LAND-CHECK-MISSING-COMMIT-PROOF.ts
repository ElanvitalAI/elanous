// LAND-CHECK-MISSING-COMMIT — 12-22 msb1: eight landing checks each spent 6+ minutes of a full core on one question, «is this PR's
// head here?». The clone is partial, so git tried to fetch the missing commit and then walked every pack. A new PR's head is always
// missing before its bundle is imported, and fetching the bundle walked every pack once more. The two shipped scripts run here against a real partial clone and real bundles.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const SCENES = ['bundle-brings-head', 'isolation-brings-head', 'isolation-upper-case', 'head-nowhere'] as const;
export type Scene = typeof SCENES[number];
const ROOT = resolve(import.meta.dir, '../../../..');

export function missingCommitScene(scene: Scene): { lazyFetches: number; walks: number; out: string } {
  const home = mkdtempSync(join(tmpdir(), 'land-missing-'));
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-C', cwd, ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  try {
    const [origin, author, clone] = [join(home, 'origin'), join(home, 'author'), join(home, 'source/ready')] as [string, string, string];
    mkdirSync(origin); mkdirSync(join(home, 'source')); mkdirSync(join(home, '.bun/bin'), { recursive: true });
    writeFileSync(join(home, '.bun/bin/bun'), '#!/bin/bash\nexit 1\n', { mode: 0o755 }); // the scene ends at the install, after both commits were found
    git(origin, 'init', '-q', '-b', 'main'); git(origin, 'config', 'uploadpack.allowFilter', 'true');
    writeFileSync(join(origin, 'a.txt'), 'main\n'); git(origin, 'add', '.'); git(origin, 'commit', '-qm', 'main');
    git(home, 'clone', '-q', `file://${origin}`, author); git(home, 'clone', '-q', '--filter=blob:none', `file://${origin}`, clone);
    const main = git(author, 'rev-parse', 'HEAD');
    writeFileSync(join(author, 'b.txt'), 'pr\n'); git(author, 'add', '.'); git(author, 'commit', '-qm', 'pr');
    const head = git(author, 'rev-parse', 'HEAD');
    const bundle = join(home, 'pr.bundle');
    if (scene === 'head-nowhere') { git(author, 'update-ref', 'refs/land-checks/main', main); git(author, 'bundle', 'create', '-q', bundle, 'refs/land-checks/main'); }
    else { git(author, 'update-ref', 'refs/land-checks/head', head); git(author, 'bundle', 'create', '-q', bundle, 'refs/land-checks/head', `^${main}`); }
    const script = join(home, 'check.sh'), trace = join(home, 'trace');
    copyFileSync(join(ROOT, 'scripts/land', scene.startsWith('isolation') ? 'isolation-remote.sh' : 'tsc-remote.sh'), script);
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, TMPDIR: home, ELN_LAND_SRC_DIRS: 'source/ready' };
    for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
    env.GIT_TRACE2_EVENT = trace;
    const said = (sha: string) => scene === 'isolation-upper-case' ? sha.toUpperCase() : sha;
    const r = spawnSync('bash', [script, '1', said(head), said(main), bundle], { env, encoding: 'utf8', timeout: 60_000 });
    // git's own trace: the child it starts to get a missing object from the promisor. The pack walk follows each one that fails.
    const children = (existsSync(trace) ? readFileSync(trace, 'utf8') : '').split('\n').filter(l => l.includes('"event":"child_start"') && l.includes('"--stdin"'));
    const lazyFetches = children.filter(l => l.includes('negotiationAlgorithm=noop')).length;
    // the check a fetch runs after it imported a bundle: every promised object of the clone
    const walks = children.filter(l => l.includes('"rev-list"') && l.includes('--exclude-promisor-objects')).length;
    return { lazyFetches, walks, out: `${r.status} ${r.stdout}`.trim().slice(0, 600) };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

export function redOf(scene: Scene): string | null {
  const r = missingCommitScene(scene);
  // each check must get as far as its install, which the scene stops: an earlier end or a timeout proves nothing
  const ends: Record<Scene, RegExp> = { 'bundle-brings-head': /root-install-failed/u, 'isolation-brings-head': /^2 .*reason=dependency_install_failed/su,
    'isolation-upper-case': /^2 .*reason=dependency_install_failed/su, 'head-nowhere': /head-missing/u };
  return r.lazyFetches > 0 || r.walks > 0 || !ends[scene].test(r.out) ? JSON.stringify(r) : null;
}
export const simWorldScenarios: readonly SimWorldScenario[] = SCENES.map(scene => ({
  id: `GOAL-LAND-CHECK-MISSING-COMMIT-PROOF${scene === 'bundle-brings-head' ? '' : `-${scene.toUpperCase()}`}`,
  title: `A land check finds a commit that is not in the clone at once: ${scene}`,
  async run() { const red = redOf(scene); return red ? simWorldFailure(red) : { ok: true }; },
}));
