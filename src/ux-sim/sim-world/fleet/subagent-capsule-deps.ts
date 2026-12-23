// SUBAGENT-CAPSULE-L2-DEPS: real git worktrees, real bun installs of a local package, synthetic model reply.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { currentElanWorkdirFacts, resolveElanWorkdirContract, loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario } from '../types.js';

export const depsCases = ['reuse', 'new-lockfile', 'broken-lockfile'] as const;
type Case = typeof depsCases[number];

export function hostDepsPreserved(repo: string, alias: string, bunVersion = Bun.version): boolean {
  const [major = 0, minor = 0] = bunVersion.split('.').map(n => Number.parseInt(n, 10));
  const bun15Plus = major > 1 || (major === 1 && minor >= 5);
  // Bun 1.5 removes the folder of a dependency that was renamed; 1.4 left it.
  const required = bun15Plus || alias === 'dep' ? [alias] : ['dep', alias];
  const fileOf = (d: string) => join(repo, 'node_modules', d, 'index.js');
  return required.every(d => existsSync(fileOf(d)))
    && [...new Set(['dep', alias])].map(fileOf).filter(existsSync).every(f => readFileSync(f, 'utf8') === 'original');
}

export async function capsuleDepsScene(root: string, name: Case) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const storeRoot = join(root, 'dependency-store');
  const savedStore = process.env.ELANOUS_WORKTREE_DEPS_DIR; process.env.ELANOUS_WORKTREE_DEPS_DIR = storeRoot;
  const repo = join(root, 'repo'); mkdirSync(join(repo, 'dep'), { recursive: true });
  const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const manifest = (alias: string) => JSON.stringify({ name: 'scene', dependencies: { [alias]: 'file:./dep' } });
  writeFileSync(join(repo, 'dep', 'package.json'), '{"name":"dep","version":"1.0.0"}'); writeFileSync(join(repo, 'dep', 'index.js'), 'original');
  writeFileSync(join(repo, '.gitignore'), 'node_modules\n'); writeFileSync(join(repo, 'package.json'), manifest('dep'));
  mkdirSync(join(repo, 'apps', 'pwa', 'dep'), { recursive: true });
  writeFileSync(join(repo, 'apps', 'pwa', 'dep', 'package.json'), '{"name":"dep","version":"1.0.0"}');
  writeFileSync(join(repo, 'apps', 'pwa', 'package.json'), manifest('dep'));
  // The host checkout never installs apps/pwa, as on a fresh spot host.
  execFileSync('bun', ['install', '--lockfile-only'], { cwd: join(repo, 'apps', 'pwa'), stdio: 'pipe' });
  const install = () => execFileSync('bun', ['install'], { cwd: repo, stdio: 'pipe' });
  install(); git(repo, ['init', '-q', '-b', 'main']); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  const main = git(repo, ['rev-parse', 'HEAD']).trim();
  let base = main; const alias = name === 'reuse' ? 'dep' : 'moved';
  if (name !== 'reuse') {
    writeFileSync(join(repo, 'package.json'), manifest('moved'));
    if (name === 'new-lockfile') install(); else writeFileSync(join(repo, 'bun.lock'), '{ not a lockfile');
    git(repo, ['commit', '-qam', 'lockfile moved']); base = git(repo, ['rev-parse', 'HEAD']).trim();
    git(repo, ['checkout', '-q', main]); // the host checkout stays on the older lockfile
  }
  const seen: Array<{ pwa: boolean; linked: boolean; target: string; write: string; content: string }> = [];
  const store = new WorkerRegistryStore(':memory:');
  try {
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => {
      const modules = join(body.cwd, 'node_modules'); const file = join(modules, alias, 'index.js');
      let write = 'written'; const linked = lstatSync(modules).isSymbolicLink();
      if (linked) for (const attempt of [() => writeFileSync(file, 'tampered'), () => writeFileSync(join(modules, 'added'), 'x')])
        try { attempt(); } catch (error) { write = (error as NodeJS.ErrnoException).code ?? 'refused'; }
      seen.push({ pwa: existsSync(join(body.cwd, 'apps', 'pwa', 'node_modules', 'dep', 'package.json')), linked, target: realpathSync(modules), write, content: readFileSync(file, 'utf8') });
      return { definition: { name: 'deps', tools: [], systemPrompt: 'Make.', omitInheritedContext: true }, provider: testFakeLlmProvider, tools: [] };
    }, { ...realChildHarnessHost, git, prExists: () => true }, { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null }, { read: () => undefined });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'deps', repo }), universe: 'sim',
      stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: ['one', 'two'].map(id => ({ id, goal: 'Make the change.', isolationTags: ['verb:make'], files: ['shared'] })),
      kind: 'subagent', params: { repo, workdir, base }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    const summaries = result.envelopes.map(e => e.summary);
    if (name === 'broken-lockfile') return { ok: seen.length === 0 && summaries.every(s => s.includes('worktree dependencies unavailable')), seen, summaries };
    const shared = seen.filter(s => s.linked); const expected = name === 'reuse' ? 2 : 1; // the first folder of a new lockfile installs its own copy
    return { ok: seen.length === 2 && seen.every(s => s.pwa) && shared.length === expected && new Set(shared.map(s => s.target)).size === 1
      && shared.every(s => s.target.startsWith(realpathSync(storeRoot)) && s.write === 'EACCES') && seen.every(s => s.content === 'original')
      && existsSync(join(shared[0]!.target, alias, 'index.js')) && hostDepsPreserved(repo, alias), seen, summaries };
  } finally {
    store.close(); setTestStateRoot(previous ?? null);
    if (savedStore === undefined) delete process.env.ELANOUS_WORKTREE_DEPS_DIR; else process.env.ELANOUS_WORKTREE_DEPS_DIR = savedStore;
  }
}
export const simWorldScenarios: readonly SimWorldScenario[] = depsCases.map(name => ({
  id: name === 'reuse' ? 'GOAL-SUBAGENT-CAPSULE-L2-DEPS-PROOF' : `SUBAGENT-CAPSULE-L2-DEPS-${name.toUpperCase()}`,
  title: `Writable capsule dependencies: ${name}`,
  async run(ctx) {
    const r = await capsuleDepsScene(join(ctx.universeRoot, name), name); ctx.recorder.event('capsule-deps', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'capsule dependencies mismatch', diff: JSON.stringify(r) };
  },
}));
