import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { createVersionResolver } from '../../../directives/version-at.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VERSION-AT-REFLOG-PERF', title: 'Version resolution stays fast across large reflogs',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'repo'), bin = join(root, 'bin');
    mkdirSync(repo, { recursive: true }); mkdirSync(bin);
    const git = (args: string[], input?: string) => {
      const r = spawnSync('/usr/bin/git', args, { cwd: repo, input, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(r.stderr); return r.stdout;
    };
    git(['init', '-q']);
    let input = '';
    for (let i = 0; i < 821; i++) {
      const data = JSON.stringify({ version: `1.2.${i}` });
      input += `commit refs/heads/main\ncommitter Test <test@example.com> ${1700000000 + i} +0000\ndata 1\nx\nM 100644 inline package.json\ndata ${data.length}\n${data}\n\n`;
    }
    git(['fast-import', '--quiet'], input);
    const hashes = git(['rev-list', '--reverse', 'refs/heads/main']).trim().split('\n');
    git(['update-ref', 'refs/remotes/origin/main', hashes[820]!]);
    const log = join(repo, '.git/logs/refs/remotes/origin/main');
    writeFileSync(log, hashes.map((hash, i) => `${i ? hashes[i - 1] : '0'.repeat(40)} ${hash} Test <test@example.com> ${1700000000 + i} +0000\tupdate\n`).join(''));
    const calls = join(root, 'calls'); writeFileSync(calls, '');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nif [ "$1" = show ]; then echo show >> '${calls}'; fi\nexec /usr/bin/git "$@"\n`); chmodSync(join(bin, 'git'), 0o755);
    const oldPath = process.env.PATH, oldCwd = process.cwd();
    try {
      process.env.PATH = `${bin}:${oldPath}`;
      const releaseRoot = join(root, 'no-releases');
      const ledger = new DecisionLedger({ stateDir: join(root, 'state'), repoRoot: repo, releaseRoot, now: () => new Date('2023-11-15T00:00:00Z') });
      const card = ledger.raise({ title: 'Publish?', category: 'publish', scqa: { s: 'Draft ready.', c: 'Publishing is irreversible.' }, options: [{ key: 'a', label: 'Publish', consequence: 'Public' }, { key: 'b', label: 'Hold', consequence: 'Delayed' }], recommendation: { option: 'b', why: 'Review first' }, raisedBy: { agent: 'codex', track: 'S' } });
      const at = createVersionResolver({ repoRoot: repo, releaseRoot });
      const historical = at('2023-11-14T22:15:00Z').dev;
      const before = at('2023-11-14T22:13:19Z').dev;
      const missing = createVersionResolver({ repoRoot: join(root, 'missing'), releaseRoot })('2023-11-15T00:00:00Z').dev;
      const empty = join(root, 'empty'); mkdirSync(empty); spawnSync('/usr/bin/git', ['init', '-q', empty]);
      const noReflog = createVersionResolver({ repoRoot: empty, releaseRoot })('2023-11-15T00:00:00Z').dev;
      const showCalls = readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).length;
      process.chdir(oldCwd);
      const state = join(root, 'cli');
      const start = performance.now();
      const cli = await simCli(['--test', state, '--config-dir', state, 'secret', 'backup', 'request-org-scope', '--bucket', 'synthetic-bucket', '--names', 'OPENAI_API_KEY'], { stateRoot: state, configRoot: state, allowPaths: [['secret', 'backup', 'request-org-scope']] });
      const elapsedMs = performance.now() - start;
      const ok = hashes.length === 821 && card.version?.dev === '1.2.820' && historical === '1.2.100' && before === null && missing === null && noReflog === null && showCalls <= 3 && cli.exitCode === 0 && cli.stdout.includes('cloud-scope\topen') && elapsedMs < 2000;
      ctx.recorder.event('version.check', { count: hashes.length, version: card.version, historical, before, missing, noReflog, showCalls, elapsedMs, cli: cli.exitCode, ok });
      return ok ? { ok: true } : { ok: false, reason: 'version or performance mismatch', diff: 'version.check' };
    } finally { process.env.PATH = oldPath; process.chdir(oldCwd); }
  },
}];
