import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { createWorkerFleet } from './fleet.js';
import { isMemoryHeavyBatchGoal } from './fleet-batch.js';
import { createTaFleetDriver } from './fleet-ta.js';
import { loadElanWorkdirPolicy, resolveElanWorkdirContract } from './workdir-contract.js';

const identity = { GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, ...identity } }).trim();
const chunk = (p: string, c: string) => `ELANOUS_POD_ARTIFACT ${Buffer.from(p, 'utf8').toString('base64url')} 1/1 ${gzipSync(Buffer.from(c, 'utf8')).toString('base64')}`;

test('isMemoryHeavyBatchGoal gates ta Pod launches by policy threshold or size:large', () => {
  expect(isMemoryHeavyBatchGoal({}, 8192)).toBe(false); expect(isMemoryHeavyBatchGoal({ expectedRamMb: 512 }, 8192)).toBe(false);
  expect(isMemoryHeavyBatchGoal({ expectedRamMb: 512, isolationTags: ['size:large'] }, 8192)).toBe(false);
  expect(isMemoryHeavyBatchGoal({ expectedRamMb: NaN }, 8192)).toBe(false);
  expect(isMemoryHeavyBatchGoal({ expectedRamMb: 8192 }, 8192)).toBe(true); expect(isMemoryHeavyBatchGoal({ expectedRamMb: 16384 }, 8192)).toBe(true);
  expect(isMemoryHeavyBatchGoal({ isolationTags: ['size:large'] }, 8192)).toBe(true);
});

test('ta slice driver deletes Pod on success and reports left when Pod deletion fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-ta-slice-'));
  try {
    const origin = join(root, 'origin.git'), repo = join(root, 'repo'), state = join(root, 'state');
    mkdirSync(origin, { recursive: true }); mkdirSync(state, { recursive: true });
    git(origin, 'init', '-q', '--bare', '-b', 'main');
    execFileSync('git', ['clone', '-q', origin, repo], { env: { ...process.env, ...identity } });
    writeFileSync(join(repo, 'part'), 'base\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base'); git(repo, 'push', '-q', 'origin', 'HEAD:main');
    const base = git(repo, 'rev-parse', 'HEAD');
    const workdir = resolveElanWorkdirContract({
      run: 'ta-test', universe: 'test', prodRoot: join(root, 'prod'), stateRoot: state, configDir: state,
      stateDirSource: 'explicit', runtimeRoot: root, execPath: process.execPath, installed: false, installedEln: null,
      repo, worktreeRoot: 'worktrees', salvageRoot: 'salvage', parentEnv: { PATH: process.env.PATH ?? '' },
    }, loadElanWorkdirPolicy());

    for (const failDelete of [false, true]) {
      const jobs = new Map<string, string>();
      let deletedCount = 0;
      const store = new WorkerRegistryStore(join(state, `registry-${failDelete}.sqlite`));
      const ta = createTaFleetDriver({
        pollMs: 1, ghToken: () => 'test-token',
        kubectl: (args, input) => {
          if (args[0] === 'apply' && input) {
            const doc = JSON.parse(input) as { kind: string; metadata: { name: string; labels?: Record<string, string> }; spec?: { template?: { spec?: { containers?: { args?: string[] }[] } } } };
            if (doc.kind === 'Job') {
              const name = doc.metadata.name, launch = doc.metadata.labels?.['elanous.launch'] ?? name;
              const meta = JSON.parse(Buffer.from(/ELANOUS_TA_META=([A-Za-z0-9_-]+)/.exec((doc.spec?.template?.spec?.containers?.[0]?.args ?? []).join(' '))![1]!, 'base64url').toString('utf8')) as { branch: string; base: string };
              const work = join(root, `slice-${failDelete}`);
              execFileSync('git', ['clone', '-q', origin, work], { env: { ...process.env, ...identity } });
              git(work, 'checkout', '-q', '-B', meta.branch, meta.base); writeFileSync(join(work, 'part'), 'done\n');
              git(work, 'commit', '-qam', 'done'); git(work, 'push', '-q', 'origin', `HEAD:refs/heads/${meta.branch}`);
              const head = git(work, 'rev-parse', 'HEAD'); rmSync(work, { recursive: true, force: true });
              jobs.set(name, [
                chunk('code-deliverable.json', JSON.stringify({ kind: 'CODE', branch: meta.branch, base: meta.base, head, files: ['part'], tests: { head, command: 'grep done part', exitCode: 0, receipt: '1' } })),
                chunk('answered-by.json', JSON.stringify({ provider: 'test-maker', model: 'test-model' })),
                `ELANOUS_POD_RESULT_MARKER ${launch} rc=0`,
              ].join('\n') + '\n');
            }
            return { status: 0, stdout: 'created', stderr: '' };
          }
          if (args[0] === '-n' && args[2] === 'get' && args[3] === 'job') return jobs.has(args[4]!) ? { status: 0, stdout: 'Complete', stderr: '' } : { status: 1, stdout: '', stderr: 'not found' };
          if (args[0] === '-n' && args[2] === 'logs') { const l = jobs.get(args[3]!.replace(/^job\//, '')); return l ? { status: 0, stdout: l, stderr: '' } : { status: 1, stdout: '', stderr: 'not found' }; }
          if (args[0] === '-n' && args[2] === 'delete' && args[3] === 'job') { if (failDelete) return { status: 1, stdout: '', stderr: 'delete failed' }; if (jobs.delete(args[4]!)) deletedCount += 1; return { status: 0, stdout: 'deleted', stderr: '' }; }
          return { status: 0, stdout: '', stderr: '' };
        },
      });
      const fleet = createWorkerFleet({ store, drivers: [ta] });
      const spawned = await fleet.spawn({ target: 'ta', owner: 'test', goal: 'Make part done', params: { workdir, verb: 'make', deliverable: 'code', base, branch: `OP/test-${failDelete}`, expectedRamMb: 16384 } });
      expect(spawned.ok).toBe(true);
      if (!spawned.ok) throw new Error(spawned.refused);
      let collected = await fleet.collect(spawned.workerId);
      for (let i = 0; i < 100 && !('refused' in collected) && !collected.final; i++) { await Bun.sleep(20); collected = await fleet.collect(spawned.workerId); }
      if ('refused' in collected) throw new Error(collected.refused);
      expect(collected.final).toBe(true); expect(collected.result?.ok, collected.result?.summary).toBe(true);
      expect(collected.result?.brains).toEqual([{ provider: 'test-maker', model: 'test-model' }]);
      expect(collected.result?.code?.branch).toBe(`OP/test-${failDelete}`);
      expect(collected.cleanup?.left.length).toBe(failDelete ? 1 : 0);
      expect(jobs.size).toBe(failDelete ? 1 : 0);
      if (!failDelete) expect(deletedCount).toBe(1);
      store.close();
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
