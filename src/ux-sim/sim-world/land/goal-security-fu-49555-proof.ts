import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { githubInstallationCredential, githubReadInstallation } from '../../../auth/github-app-token.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadHqGitOffloadPolicy } from '../../../kit/hq-git-offload/index.js';
import { resolveFacts } from '../../../kit/resource-facts/index.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SECURITY-FU-49555-PROOF',
    title: 'Verify #49555 authz grant scoping and non-leakage',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'security-fu-49555');
      mkdirSync(root, { recursive: true });
      const failures: string[] = [];
      const check = (label: string, ok: boolean, detail?: string) => {
        ctx.recorder.event('check', { label, ok, ...(detail ? { detail } : {}) });
        if (!ok) failures.push(detail ? `${label}: ${detail}` : label);
      };

      try {
        const url = loadHqGitOffloadPolicy()?.mirror_seed.forge_url;
        if (!url) return simWorldFailure('missing forge_url in hq-git-offload policy', 'missing forge_url');
        const repoName = url.split('/').at(-1)!.slice(0, -4);
        const configPath = join(root, 'app.json');
        const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
        writeFileSync(configPath, JSON.stringify({ id: 1, installation_id: 2, pem }));
        const now = 1_760_000_000_000;
        const validExpiry = new Date(now + 3_600_000).toISOString();
        const token = 'ghs_sim49555token';

        // C1: githubReadInstallation rejects repository_selection: 'all' and non-array repositories
        const allReposGrant = githubReadInstallation(repoName, {
          configPath,
          now: () => now,
          fetch: () => ({
            token,
            expires_at: validExpiry,
            permissions: { contents: 'read', metadata: 'read' },
            repository_selection: 'all',
            repositories: [{ name: repoName }],
          }) as unknown as ReturnType<NonNullable<Parameters<typeof githubReadInstallation>[1]>['fetch'] & object>,
        });
        check('C1.reject-repository-selection-all', allReposGrant === null, `got ${JSON.stringify(allReposGrant)}`);

        const nonArrayReposGrant = githubReadInstallation(repoName, {
          configPath,
          now: () => now,
          fetch: () => ({
            token,
            expires_at: validExpiry,
            permissions: { contents: 'read' },
            repository_selection: 'selected',
            repositories: { length: 1, 0: { name: repoName } },
          }) as unknown as ReturnType<NonNullable<Parameters<typeof githubReadInstallation>[1]>['fetch'] & object>,
        });
        check('C1.reject-non-array-repositories', nonArrayReposGrant === null, `got ${JSON.stringify(nonArrayReposGrant)}`);

        const writeGrant = githubReadInstallation(repoName, {
          configPath,
          now: () => now,
          fetch: () => ({
            token,
            expires_at: validExpiry,
            permissions: { contents: 'write' },
            repositories: [{ name: repoName }],
          }),
        });
        check('C1.reject-write-permission', writeGrant === null);

        const validReadGrant = githubReadInstallation(repoName, {
          configPath,
          now: () => now,
          fetch: () => ({
            token,
            expires_at: validExpiry,
            permissions: { contents: 'read', metadata: 'read' },
            repository_selection: 'selected',
            repositories: [{ name: repoName }],
          }) as unknown as ReturnType<NonNullable<Parameters<typeof githubReadInstallation>[1]>['fetch'] & object>,
        });
        check('C1.accept-scoped-read-grant', validReadGrant?.token === token);

        // E1: write-scoped githubInstallationCredential outside the scored read-only path keeps working
        let writeRequestBody: unknown;
        const writeCred = githubInstallationCredential({
          configPath,
          now: () => now,
          scope: { repository: repoName },
          fetch: (_url, _jwt, body) => {
            writeRequestBody = body;
            return { token: 'ghs_write49555', expires_at: validExpiry };
          },
        });
        check('E1.write-credential-unchanged', writeCred?.token === 'ghs_write49555');
        check('E1.write-request-shape', JSON.stringify(writeRequestBody) === JSON.stringify({
          repositories: [repoName],
          permissions: { contents: 'write', pull_requests: 'write' },
        }));

        // U1: Replay the scored #49555 spot path with synthetic inputs
        const repo = join(root, 'hq');
        git(root, 'init', '-q', '-b', 'main', repo);
        git(repo, 'commit', '-qm', 'golden', '--allow-empty');
        const warm = git(repo, 'rev-parse', 'HEAD');
        const golden = hostPathAbsolute(hostPath('cache', { id: 'spot-golden' }), root);
        git(root, 'init', '-q', '-b', 'main', golden);
        git(golden, 'fetch', '-q', repo, 'main:refs/remotes/origin/main');
        git(golden, 'checkout', '-q', '--detach', warm);
        writeFileSync(join(repo, 'delta'), 'security-fu-49555');
        git(repo, 'add', 'delta');
        git(repo, 'commit', '-qm', 'increment');
        const head = git(repo, 'rev-parse', 'HEAD');
        git(repo, 'update-ref', 'refs/remotes/origin/main', head);

        const host = 'synthetic-spot';
        const nowDate = new Date(now);
        const facts = resolveFacts({
          now: nowDate,
          ledger: null,
          policy: null,
          actors: [{
            id: 'host:' + host,
            kind: 'host',
            host,
            declaredState: 'active',
            state: 'active',
            reason: null,
            meta: { preemptible: true, factsAt: nowDate.toISOString() },
          }],
        });
        const encoded = Buffer.from('x-access-token:' + token).toString('base64');
        writeFileSync(join(root, 'eln'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
        writeFileSync(join(root, 'git'), `#!/bin/bash
set -eu
if [[ "$*" == *https://* && "$*" == *fetch* ]]; then
  touch "$TRACE"
  test "$GIT_ALLOW_PROTOCOL" = https
  test "$GIT_CONFIG_KEY_0" = http.extraHeader
  test "$GIT_CONFIG_VALUE_0" = "Authorization: Basic ${encoded}"
  unset GIT_CONFIG_VALUE_0 GIT_CONFIG_KEY_0
  export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_COUNT=0
  exec "${Bun.which('git')}" -C "$2" fetch -q --no-tags "${repo}" "${head}:refs/heads/base"
fi
exec "${Bun.which('git')}" "$@"\n`, { mode: 0o700 });

        for (const mode of ['selected', 'all-repos'] as const) {
          const worker = join(root, mode);
          const trace = worker + '.trace';
          const policy = loadFleetConductorPolicy();
          const scripts: string[] = [];
          const remote = liveBatchRemote(url, 30_000, {
            repoDir: worker,
            policy: { ...policy, placement: { ...policy.placement, remoteRepo: worker } },
            spotApp: {
              configPath,
              now: () => now,
              fetch: () => ({
                token,
                expires_at: validExpiry,
                permissions: { contents: 'read', metadata: 'read' },
                repository_selection: mode === 'all-repos' ? 'all' : 'selected',
                repositories: [{ name: repoName }],
              }) as unknown as ReturnType<NonNullable<Parameters<typeof githubReadInstallation>[1]>['fetch'] & object>,
            },
            exec(argv) {
              const script = argv.at(-1)!.replace('bash -lc ', 'bash -c ');
              scripts.push(script);
              return spawn('bash', ['-c', script], {
                env: {
                  NODE_ENV: 'test',
                  HOME: root,
                  TMPDIR: root,
                  TRACE: trace,
                  PATH: root + ':' + process.env.PATH,
                  GIT_ALLOW_PROTOCOL: 'file',
                },
              });
            },
            pin() {
              throw Error('reached capsule pin');
            },
          }, { repo, facts, shipSpots: true });

          check(`U1.${mode}.ready`, (await remote.ready(host)) === true);
          const result = await remote.run(host, { id: mode, goal: 'Verify #49555' });
          check(`U1.${mode}.pin`, result.state === 'finished' && result.envelope.summary.includes('reached capsule pin'));
          check(`U1.${mode}.delta`, git(worker, 'show', head + ':delta') === 'security-fu-49555');
          check(`U1.${mode}.https-trace`, existsSync(trace) === (mode === 'selected'));
          check(`U1.${mode}.push-disabled`, git(worker, 'config', 'remote.origin.pushurl') === 'disabled://gateway');
          const visible = scripts.join(' ') + JSON.stringify(result) + readFileSync(join(worker, '.git/config'), 'utf8');
          check(`U1.${mode}.no-token-leak`, !visible.includes(token) && !visible.includes(encoded));
        }

        ctx.recorder.event('simkit.metric', { tasks: 1, completed: failures.length === 0 ? 1 : 0, hints: 0 });
        if (failures.length > 0) {
          return simWorldFailure(failures[0], failures.join('\n'));
        }
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
