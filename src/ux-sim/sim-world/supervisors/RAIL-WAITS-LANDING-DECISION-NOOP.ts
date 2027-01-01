import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { decisions } from '../../../loops/rail-landing.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-WAITS-LANDING-DECISION-NOOP',
  title: 'Rail waits for an authorization of the measured landing',
  async run(ctx) {
    const root = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', `rail-sim-${ctx.seed}-`));
    try {
    const repo = join(root, 'repo.git');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    const land = (path: string, content: string) => {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), content);
      git('add', path); git('commit', '-qm', content);
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      return git('rev-parse', 'HEAD');
    };
    git('init', '-qb', 'main');
    const base = land('README.md', 'base');
    const approved = land('src/kit/brain-supply/live.ts', 'safe landing');
    const errors: string[] = [], installed: string[] = [];
    const invoke = () => railLedgerRun(['fake-install'], {
      stateRoot: root, installedCommit: () => base,
      env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail-on-landing/GUARDIAN', ELANOUS_WHY: 'rail: synthetic landing' },
      err: line => errors.push(line), out: () => {},
      spawn: (_argv, env) => { installed.push(env.RAIL_PINNED_SHA!); return 0; },
    }, { pinRepo: repo, railDir: join(root, 'rail') });
    const record = (head: string, batch: string, decision: string) => {
      mkdirSync(join(root, 'loops'), { recursive: true });
      writeFileSync(decisions(root), JSON.stringify({ pair: base + '..' + head, batch, decision }) + '\n');
    };
    const markGreen = (head: string) => {
      mkdirSync(join(root, 'land-rail'), { recursive: true });
      writeFileSync(join(root, 'land-rail', 'main-status.json'), JSON.stringify({ status: 'green', head, checkedAt: new Date().toISOString(), failingChecks: [] }));
    };
    // A synthetic landing trigger must not turn an unverified or unrelated decision into success.
    assert.equal(await invoke(), 78, 'unverified main must refuse with 78');
    assert.match(errors.join('\n'), /no GREEN main check/);
    markGreen(approved);
    record(approved, base + '..' + '0'.repeat(40), 'auto');
    assert.equal(await invoke(), 78, 'unrelated batch must refuse with 78');
    assert.match(errors.join('\n'), /no valid landing decision/);
    assert.deepEqual(installed, []);
    // A rejected measured batch is a deliberate hold, not an installation.
    record(approved, base + '..' + approved, 'reject');
    assert.equal(await invoke(), 4, 'rejected batch must hold with 4');
    assert.deepEqual(installed, []);
    // A later risky landing cannot ride the earlier approval.
    record(approved, base + '..' + approved, 'auto');
    const risky = land('src/auth/access.ts', 'risky landing');
    markGreen(risky);
    assert.equal(await invoke(), 78, 'later green must not make an unmeasured approved prefix installable');
    assert.deepEqual(installed, []);
    writeFileSync(join(root, 'land-rail', 'installable-main.json'), JSON.stringify({ head: approved, passed: [approved] }));
    assert.equal(await invoke(), 0, 'approved prefix before risky landing must succeed with 0');
    assert.deepEqual(installed, [approved]);
    ctx.recorder.event('rail.landing.proved', { missing: 78, invalid: 78, rejected: 4, approved: 0, installs: installed.length });
    return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
