import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { checkMainWebBuild, type WebBuildIo } from '../../../land-graph/train/main-web-build.js';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import { mainStatus } from '../../../land-graph/train/main-status.js';
import { screenBeforeLand, screenChanged } from '../../../land-graph/train/screen-before-land.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'MAIN-STATUS-SEES-THE-WEB-BUILD', PR = 57639; // not-policy: fixture PR from the incident
const RED = 1; // not-policy: the fixture compiler's failing exit code
const YIELD_MS = 0; // not-policy: let the fixture build settle

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'A shared type import is built before landing and a broken main is visible',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), root = join(ctx.universeRoot, 'state');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (result.status !== 0) throw Error(result.stderr);
      return result.stdout.trim();
    };
    const file = (name: string, text: string) => { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), text); };
    git('init', '-q'); git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid');
    file('apps/pwa/src/index.ts', "import type { Shared } from '../../../src/shared';\nexport type Screen = Shared;\n");
    file('src/shared.ts', 'export type Shared = string;\n');
    file('src/extra.ts', 'export type Extra = string;\n');
    git('add', '.'); git('commit', '-qm', 'good'); const good = git('rev-parse', 'HEAD');
    file('src/shared.ts', "import type { Extra } from './extra';\nexport type Shared = Extra;\n");
    git('commit', '-qam', `shared type import (#${PR})`); const bad = git('rev-parse', 'HEAD');
    if (git('diff', '--name-only', good, bad).startsWith('apps/pwa/')) return simWorldFailure('fixture touches the screen');
    let finish: (result: { rc: number; out: string }) => void = () => {}, builds = 0, built = '';
    const look = () => screenBeforeLand(root, repo, good, { pr: PR, head: bad }, async commit => {
      builds++; built = git('show', `${commit}:src/shared.ts`);
      return new Promise(resolve => { finish = resolve; });
    });
    const first = look();
    if (first.go || !('wait' in first) || !built.includes('import type') || builds !== 1) return simWorldFailure('the merged screen was not built', JSON.stringify(first));
    finish({ rc: RED, out: 'fixture type error' });
    await Bun.sleep(YIELD_MS); await Bun.sleep(YIELD_MS);
    if (!('red' in look())) return simWorldFailure('the failing merged build did not hold the PR');
    const now = new Date('2026-12-26T01:11:00Z');
    const io: WebBuildIo = { clock: () => now, changed: () => ['src/shared.ts'], reaches: (from, to) => screenChanged(repo, from, to),
      commits: () => [{ commit: bad, title: `shared type import (#${PR})` }],
      build: async head => ({ rc: head === good ? 0 : RED, out: 'fixture type error' }) };
    await checkMainWebBuild(root, good, io);
    await checkMainWebBuild(root, bad, io);
    recordGreen(root, bad, now);
    const status = mainStatus(root, now, bad);
    if (status.status !== 'web-broken' || status.checkStatus !== 'green' || status.web?.first?.commit !== bad || status.web.first.pr !== PR || !status.summary?.includes(good))
      return simWorldFailure('main status missed the web failure', JSON.stringify(status));
    file('other.txt', 'unrelated'); git('add', 'other.txt'); git('commit', '-qm', 'other');
    const other = git('rev-parse', 'HEAD');
    await checkMainWebBuild(root, other, io);
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const goals = Object.values(readLedger({ dir }).goals).filter(goal => goal.id.startsWith('MAIN-BROKEN-WEB-BUILD-'));
    const reports = failures(root).filter(row => row.ref === 'main-web-build' && row.closed === undefined);
    if (goals.length !== 1 || reports.length !== 1 || !goals[0]?.goal?.includes(bad) || !goals[0]?.goal?.includes(good))
      return simWorldFailure('the repair goal is missing or duplicated', JSON.stringify({ goals, reports }));
    const verdict = screenBeforeLand(root, repo, bad, { pr: PR, head: other }, async () => ({ rc: RED, out: 'fixture type error' }));
    if (!verdict.go) return simWorldFailure('broken main held an unrelated landing', JSON.stringify(verdict));
    ctx.recorder.event('web-build', { good, bad, pr: PR, builds, status: status.status });
    return { ok: true };
  },
}];
