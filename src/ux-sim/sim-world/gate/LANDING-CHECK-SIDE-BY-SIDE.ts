// CHECKS-SIDE-BY-SIDE — S: before a PR lands, 68 rule files and its own tests run, each in its own process, and the desk ends the check after 15 minutes.
// C: one after the other they took 11 to 12.5 minutes on five checks (12-28, 12-29), which ended without an answer.
// Q: can they run side by side without a different answer? A: policy.atOnce at a time; a file that fails beside others runs again alone and only that run counts.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cheapScript } from '../../../kit/gate-desk/cheap-check.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** A test file that writes when it starts and ends. `body` runs in between with the number of files running at that moment. */
const file = (name: string, log: string, live: string, body: string): string => `import {test,expect} from 'bun:test'; import {appendFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
test('${name}', () => { writeFileSync('${live}/${name}', ''); Bun.sleepSync(700); const beside = readdirSync('${live}').length;
  appendFileSync('${log}', '${name} ' + beside + ' ' + process.pid + '\\n'); Bun.sleepSync(700); rmSync('${live}/${name}'); ${body} });\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDING-CHECK-SIDE-BY-SIDE',
  title: 'The rule files of the check before a landing run side by side and answer as if each had run alone',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, `side-${ctx.seed}-`)), repo = join(root, 'repo'), live = join(root, 'live'), log = join(root, 'log');
    const git = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
      return r.stdout.trim();
    };
    try {
      mkdirSync(join(repo, 'scripts'), { recursive: true }); mkdirSync(live);
      const put = (path: string, text: string) => writeFileSync(join(repo, path), text);
      git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'sim@example.invalid');
      put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');\n");
      put('value.ts', 'export const value = 1;\n');
      for (let i = 0; i < 6; i++) put(`rule-${i}.test.ts`, file(`rule-${i}`, log, live, 'expect(1).toBe(1);'));
      put('shy.test.ts', file('shy', log, live, 'expect(beside).toBe(1);')); // red whenever another file runs beside it
      git('add', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
      put('value.ts', 'export const value = 2;\n'); git('add', '.'); git('commit', '-qm', 'good'); const good = git('rev-parse', 'HEAD');
      put('rule-3.test.ts', file('rule-3', log, live, 'expect(1).toBe(2);')); git('add', '.'); git('commit', '-qm', 'bad'); const bad = git('rev-parse', 'HEAD');

      const check = (head: string, atOnce: number | undefined, more: Record<string, string> = {}) => {
        git('checkout', '-q', '--detach', head); writeFileSync(log, '');
        const policy = { tests: ['shy.test.ts', 'rule-*.test.ts'], timeoutSec: 60, perTestTimeoutSec: 60, ...(atOnce ? { atOnce } : {}) };
        const r = spawnSync(process.execPath, ['-e', cheapScript({ head, main, skip_coverage: '1', ...more }, policy)],
          { cwd: repo, env: { ...process.env, ELANOUS_CHEAP_BASELINE_CACHE: join(root, 'cache') }, encoding: 'utf8', timeout: 90_000 });
        const rows = readFileSync(log, 'utf8').trim().split('\n').map(l => l.split(' ')).map(([name, beside, pid]) => ({ name: name!, beside: Number(beside), pid: pid! }));
        let failures: string[] | null = null;
        try { failures = (JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '') as { failures: string[] }).failures; } catch { /* no answer */ }
        return { rc: r.status, failures, rows, most: Math.max(...rows.map(x => x.beside)), err: r.stderr.slice(-300) };
      };

      const three = check(good, 3);
      ctx.recorder.event('gate.side-by-side', { rc: three.rc, most: three.most, runs: three.rows.length });
      if (three.most !== 3) return simWorldFailure('C1: the rule files did not run three at a time', JSON.stringify(three));
      if (new Set(three.rows.map(r => r.pid)).size !== three.rows.length) return simWorldFailure('C1: two files shared a process', JSON.stringify(three.rows));
      // E1: red beside others, then alone: only the run alone counts, and there is one.
      const shy = three.rows.filter(r => r.name === 'shy');
      if (three.rc !== 0 || three.failures?.length !== 0) return simWorldFailure('E1: a failure that others caused was held against the PR', JSON.stringify(three));
      if (shy.at(-1)?.beside !== 1 || three.rows.length !== 6 + shy.length || shy.length !== 2) return simWorldFailure('E1: the second run was not alone, or a passing file ran twice', JSON.stringify(three.rows));

      // E2: a real failure stays one.
      const red = check(bad, 3);
      if (red.rc !== 1 || JSON.stringify(red.failures) !== '["rule-3.test.ts > rule-3"]') return simWorldFailure('E2: a real failure was lost', JSON.stringify(red));

      // C2: without the value, and on the next try after too much memory, one at a time as before.
      for (const [why, got] of [['no value', check(good, undefined)], ['after too much memory', check(good, 3, { group_size: '1' })]] as const)
        if (got.rc !== 0 || got.most !== 1 || got.rows.length !== 7) return simWorldFailure(`C2: ${why}: not one at a time`, JSON.stringify(got));
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
