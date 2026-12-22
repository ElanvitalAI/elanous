import { mainCheck } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';
import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { decisions, inspectLanding } from '../../../loops/rail-landing.js';
import { bulkHeld, canaryLedger, launchIfOpen } from '../../../worker/fleet-canary-ledger.js';
import { runCanaryRail } from '../fleet/rail-graph-canary-nodes.js';

for (const stop of ['handoff', 'receipt', 'harvest']) test('rail resumes after interruption at ' + stop, async () => {
  const root = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'rail-resume-'));
  const db = canaryLedger(root);
  try {
    const git = (...args: string[]) => {
      const r = runGitCommand(root, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args]);
      if (r.status) throw Error(r.stderr);
      return r.stdout.trim();
    };
    git('init', '-qb', 'main');
    const commit = (content: string) => {
      writeFileSync(join(root, 'runtime.ts'), content);
      git('add', 'runtime.ts');
      git('commit', '-qm', content);
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      return git('rev-parse', 'HEAD');
    };
    let installed = commit('base');
    const sha = commit('approved');
    mainCheck(root, 'green', sha);
    mkdirSync(join(root, 'loops'));
    writeFileSync(decisions(root), JSON.stringify({ ...inspectLanding(root, installed, sha), decision: 'auto' }) + '\n');
    const host = 'sim-' + process.pid;
    const facts = resolveFacts({ policy: null, actors: [{ id: 'host:' + host, kind: 'host', host,
      declaredState: 'on', state: 'on', reason: null, meta: { tags: ['role:hand'], health: 'healthy' } }] });
    const calls: string[] = [], codes: number[] = [];
    const install = async (out: (line: string) => void) => {
      const rc = await railLedgerRun([], { stateRoot: root, host, out, installedCommit: () => installed,
        env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail' }, railAllowed: () => true, readWorldFacts: () => facts,
        installHost: async call => {
          calls.push(call.sha);
          installed = call.sha;
          return { ok: true, installedSha: installed };
        } }, { worldHosts: true, railDir: join(root, 'rail'), pinRepo: root });
      codes.push(rc);
      return rc;
    };
    // A short fleet produces a real terminal failure, distinct from an unfinished harvest.
    const run = () => runCanaryRail(root, install, { facts,
      incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} } }, undefined, true);
    if (stop === 'receipt') {
      expect(await install(() => {})).toBe(0);
      expect(db.query('SELECT installSha, fact FROM installs').values()).toEqual([[sha, 'fleet-canary-pending']]);
    } else {
      db.exec(`CREATE TRIGGER interrupt BEFORE INSERT ON ${stop === 'handoff' ? 'events' : 'results'}
        BEGIN SELECT RAISE(ABORT, 'Interrupted write'); END`);
      if (stop === 'handoff') await expect(install(() => {})).rejects.toThrow('Interrupted write');
      else await expect(run()).rejects.toThrow('Interrupted write');
      db.exec('DROP TRIGGER interrupt');
      if (stop === 'harvest') db.exec('UPDATE installs SET started=1');
    }
    expect(calls).toEqual([sha]);
    expect(bulkHeld(root)).toBe(false);
    expect(launchIfOpen(root, () => {})).toBe(true);
    expect(db.query('SELECT * FROM results').values()).toEqual([]);
    const next = commit('undecided');
    expect(await install(() => {})).toBe(78);
    // A recorded hold keeps the installed SHA eligible for canary recovery.
    appendFileSync(decisions(root), JSON.stringify({ ...inspectLanding(root, sha, next), decision: 'reject' }) + '\n');
    const retry = await run();
    expect(codes.at(-1)).toBe(4);
    expect(retry.path).toContain('canary');
    expect(retry.path).toContain('ledger-rc');
    expect(db.query('SELECT installSha FROM results').values()).toEqual([[sha]]);
    expect(db.query('SELECT installSha FROM events').values()).toEqual([[sha]]);
    expect(db.query('SELECT * FROM installing').values()).toEqual([]);
    const checked = await run();
    expect(checked.path[checked.path.indexOf('install') + 1]).toBe('checked');
    expect(codes.slice(-2)).toEqual([4, 4]);
    expect(calls).toEqual([sha]);
    expect(bulkHeld(root)).toBe(false);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
}, 30000);
