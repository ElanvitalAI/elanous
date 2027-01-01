import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { createRailInstallDevice } from '../../../kit/stage-ledger/rail-world-install.js';
import type { SimWorldScenario } from '../types.js';

const sha = '2222222222222222222222222222222222222222';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-CONNECTION-LOST-WHILE-SAVING',
  title: 'A connection breaks while saving a checkout and the other servers install',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'pin');
    const railDir = join(root, 'rail');
    const ssh = join(root, 'ssh');
    const calls = join(root, 'ssh-calls');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', repo]);
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://example.invalid/repo.git']);
    writeFileSync(ssh, `#!/bin/sh
host=''
for a; do last="$a"; case "$a" in hq|worker-a|worker-b) host="$a";; esac; done
case "$last" in
  *"'status' '--porcelain'"*) echo "$host status" >> '${calls}'; [ "$host" = worker-b ] && exit 255;;
  *"'self-update'"*) echo "$host self-update" >> '${calls}';;
esac
case "$last" in
  *"'rev-parse' 'HEAD'"*) echo '${sha}';;
  *"'eln' '--version'"*) echo 'build ${sha}';;
  *verify-screen*|*"'cat'"*) echo '{"commit":"${sha}"}';;
esac
`, { mode: 0o755 });
    const facts = resolveFacts({ policy: null, actors: ['hq', 'worker-a', 'worker-b'].map(host => ({
      id: `host:${host}`, kind: 'host', host, declaredState: 'on', state: 'on', reason: null,
      meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' },
    })) });
    const observations: Array<[string, string, number | null]> = [];
    const restarts: string[] = [];
    const errors: string[] = [];
    const rc = await railLedgerRun([], {
      stateRoot: root, host: 'hq', env: { ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'rail:sim' },
      out: () => {}, err: line => errors.push(line), railAllowed: () => true, readWorldFacts: () => facts,
      installHost: createRailInstallDevice('fake-local', repo, undefined, { sshCommand: ssh, restMs: 0 }),
      observeHostFailure: (host, detail, code) => observations.push([host, detail, code]),
      restartHQ: async (_dir, installed) => { restarts.push(installed); },
      raiseIncident: () => 'raised', spawn: () => { throw new Error('unexpected shell wrapper'); },
    }, { worldHosts: true, railDir, pin: sha, rollbackOnFail: true });
    const rows = readFileSync(join(root, 'stage-ledger', 'rail.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const result = rows.find(row => row.phase === 'result');
    const log = readFileSync(calls, 'utf8');
    const actual = { rc, isolated: result?.meta?.isolatedHosts, installed: result?.meta?.installedHosts, observations, restarts, errors };
    ctx.recorder.event('rail.connection-lost', actual);
    const isolated = result?.meta?.isolatedHosts ?? [];
    const installed = result?.meta?.installedHosts ?? [];
    const ok = rc === 0 && log.split('\n').includes('worker-b status')
      && isolated.length === 1 && isolated[0].host === 'worker-b' && isolated[0].transportRc === 255 && isolated[0].installedSha === null
      && observations.length === 1 && observations[0]?.[0] === 'worker-b' && observations[0]?.[2] === 255
      && restarts.length === 1 && restarts[0] === '2222222222222222222222222222222222222222'
      && installed.includes('worker-a') && installed.length === 1
      && log.split('\n').includes('hq self-update')
      && log.split('\n').includes('worker-a self-update');
    return ok ? { ok: true } : { ok: false, reason: 'connection-lost contract mismatch', diff: JSON.stringify(actual) };
  },
}];
