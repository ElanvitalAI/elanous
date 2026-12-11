// AGENT-GIT-FORCE-GUARD-1 — The real git wrapper refuses all four force-push forms without changing remote refs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { runGitCli } from '../../../git-fs/git-cli.js';

const CELL = 'AGENT-GIT-FORCE-GUARD-1';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'AGENT-GIT-FORCE-REFUSED',
    title: 'The real git wrapper refuses all four force-push forms without changing remote refs',
    async run(ctx) {
      const root = join(ctx.universeRoot, `force-refused-s${ctx.seed}`);
      const remote = join(root, 'remote.git');
      const repo = join(root, 'repo');
      const stateDir = join(root, 'state');
      mkdirSync(remote, { recursive: true });
      mkdirSync(repo, { recursive: true });
      mkdirSync(stateDir, { recursive: true });

      const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
      git(remote, 'init', '--bare', '-q');
      git(repo, 'init', '-q', '-b', 'main');
      git(repo, 'config', 'user.name', 'SimKit');
      git(repo, 'config', 'user.email', 'simkit@example.invalid');
      writeFileSync(join(repo, 'a.txt'), 'v1\n');
      git(repo, 'add', 'a.txt');
      git(repo, 'commit', '-q', '-m', 'seed main\n\nSeat: OPC\nRuntime: eln\nModel: none');
      git(repo, 'remote', 'add', 'origin', remote);
      const seedSha = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'push', '-q', 'origin', `${seedSha}:refs/heads/main`, `${seedSha}:refs/heads/OP/topic`);
      git(repo, 'checkout', '-q', '-b', 'OP/topic');
      writeFileSync(join(repo, 'a.txt'), 'v2\n');
      git(repo, 'commit', '-q', '-am', 'local topic commit\n\nSeat: OPC\nRuntime: eln\nModel: none');

      const refsBefore = git(repo, 'ls-remote', '--heads', remote);
      const savedEnv = {
        ELANOUS_TRACK: process.env.ELANOUS_TRACK,
        ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
        ELANOUS_ALLOW_UNSAFE_PUSH: process.env.ELANOUS_ALLOW_UNSAFE_PUSH,
      };
      const savedExitCode = process.exitCode;
      const results: Array<{ label: string; rc: number; stderr: string; refsUnchanged: boolean }> = [];

      try {
        process.env.ELANOUS_TRACK = 'OPC';
        process.env.ELANOUS_STATE_DIR = stateDir;
        delete process.env.ELANOUS_ALLOW_UNSAFE_PUSH;

        const forms: ReadonlyArray<{ label: string; args: string[] }> = [
          { label: '--force', args: ['-C', repo, 'push', '--force', 'origin', 'HEAD:OP/topic'] },
          { label: '-f', args: ['-C', repo, 'push', '-f', 'origin', 'HEAD:OP/topic'] },
          { label: '--force-with-lease', args: ['-C', repo, 'push', '--force-with-lease', 'origin', 'HEAD:OP/topic'] },
          { label: '+refspec', args: ['-C', repo, 'push', 'origin', '+HEAD:OP/topic'] },
        ];

        for (const form of forms) {
          let stderr = '';
          const origWrite = process.stderr.write.bind(process.stderr);
          process.stderr.write = ((chunk: unknown) => {
            stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8');
            return true;
          }) as typeof process.stderr.write;
          process.exitCode = 0;
          try {
            runGitCli(form.args);
          } finally {
            process.stderr.write = origWrite;
          }
          const rc = Number(process.exitCode ?? 0);
          const refsAfter = git(repo, 'ls-remote', '--heads', remote);
          results.push({ label: form.label, rc, stderr, refsUnchanged: refsAfter === refsBefore });
        }
      } finally {
        process.exitCode = savedExitCode ?? 0;
        for (const [k, v] of Object.entries(savedEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }

      const ledgerFile = join(stateDir, 'git', 'push-guard.jsonl');
      const ledgerRows = existsSync(ledgerFile)
        ? readFileSync(ledgerFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
        : [];
      const allRefused =
        results.length === 4 &&
        results.every(r => r.rc === 1 && r.stderr.includes('push guard refused') && r.refsUnchanged) &&
        ledgerRows.length === 4 &&
        ledgerRows.every(row => row.verdict === 'refused' && row.bypassed === false);

      ctx.recorder.event('force.guard.matrix', {
        cell: CELL,
        forms: results.map(r => ({ label: r.label, rc: r.rc, refsUnchanged: r.refsUnchanged })),
        ledgerCount: ledgerRows.length,
        allRefused,
      });

      if (!allRefused) {
        return {
          ok: false,
          reason: 'Expected all four force-push forms to return rc=1, emit refusal, leave refs unchanged, and log one row each',
          diff: JSON.stringify({ results, ledgerCount: ledgerRows.length }),
        };
      }
      return { ok: true };
    },
  },
];
