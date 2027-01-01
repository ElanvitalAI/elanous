// CHEAP-CHECK-ENDS-IN-TIME — When time expires, cheap-check records tests run and results, reruns only failed files on main, and always answers
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { cheapResult, cheapScript, noteWideCheck, wideCheckDue } from '../../../kit/gate-desk/cheap-check.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadPregateRatchet, parsePregateLightPolicy } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface Receipt {
  verdict: string;
  failures: string[];
  selection?: { tests: number; of: number; cut: boolean; late?: string[] };
}

const simulationJob = (params: Readonly<Record<string, string>>): Job => ({
  schema: 1,
  key: 'sim-cheap-check',
  kind: 'cheap-check',
  by: 'simkit',
  params,
  status: 'running',
  attempt: 1,
  submittedAt: '2026-01-01T00:00:00.000Z',
  queuedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  host: 'simulator',
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CHEAP-CHECK-ENDS-IN-TIME',
    title: 'When time expires, cheap-check records tests run and results, reruns only failed files on main, and always answers',
    async run(ctx) {
      const startedAt = Date.now();
      const ratchet = loadPregateRatchet();
      const policyBudget = ratchet?.affectedBudgetSec;
      if (!Number.isInteger(policyBudget) || (policyBudget ?? 0) < 1) {
        return simWorldFailure(
          'pregate-light.yaml must configure a positive integer ratchet.affected_budget_sec',
          `affectedBudgetSec=${String(policyBudget)}`,
        );
      }
      let rejectsInvalidBudget = true;
      for (const bad of [0, -1, 1.5, '12']) {
        try {
          parsePregateLightPolicy(JSON.stringify({ schema: 1, ratchet: { timeout_sec: 600, affected_budget_sec: bad, tests: ['a.test.ts'] } }));
          rejectsInvalidBudget = false;
        } catch { /* expected */ }
      }
      if (!rejectsInvalidBudget) {
        return simWorldFailure('parsePregateLightPolicy must reject invalid affected_budget_sec', 'invalid budget accepted');
      }

      const cwd = join(ctx.universeRoot, 'repo');
      const stateRoot = join(ctx.universeRoot, 'state');
      const cacheRoot = join(ctx.universeRoot, 'cache');
      const ran = join(ctx.universeRoot, 'ran');
      mkdirSync(cwd, { recursive: true });

      const git = (...args: string[]) => {
        const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
        if (r.status) throw new Error(r.stderr);
        return r.stdout.trim();
      };
      const put = (path: string, text: string) => {
        mkdirSync(dirname(join(cwd, path)), { recursive: true });
        writeFileSync(join(cwd, path), text);
      };
      const near = (name: string, expectExpr: string) => put(
        `${name}.test.ts`,
        `import { test, expect } from 'bun:test'; import { appendFileSync } from 'node:fs'; import { hub } from './hub.ts';\n`
        + `test('${name}', () => { appendFileSync(${JSON.stringify(ran)}, '${name}\\n'); Bun.sleepSync(350); expect(hub).${expectExpr}; });\n`,
      );

      git('init', '-qb', 'main');
      git('config', 'user.email', 'sim@example.invalid');
      git('config', 'user.name', 'SimKit');
      put('hub.ts', 'export const hub = 1;\n');
      for (let i = 0; i < 24; i++) {
        const id = `near${String(i).padStart(2, '0')}`;
        near(id, i === 1 ? 'toBe(99)' : 'toBeGreaterThan(0)');
      }
      put('always.test.ts', `import { test } from 'bun:test'; import { appendFileSync } from 'node:fs'; test('always', () => appendFileSync(${JSON.stringify(ran)}, 'always\\n'));\n`);
      put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');\n");
      git('add', '.');
      git('commit', '-qm', 'main');
      const main = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', main);

      put('hub.ts', 'export const hub = 2;\n');
      git('commit', '-qam', 'head');
      const head = git('rev-parse', 'HEAD');
      git('checkout', '-q', '--detach', head);

      const env = { ...process.env, ELANOUS_CHEAP_BASELINE_CACHE: cacheRoot };
      const r1 = spawnSync(
        process.execPath,
        ['-e', cheapScript({ head, main }, { tests: ['always.test.ts'], timeoutSec: 60, perTestTimeoutSec: 60, affectedBudgetSec: 2 })],
        { cwd, env, encoding: 'utf8' },
      );
      const outcome1 = cheapResult(
        simulationJob({ pr: '52129', head, main }),
        r1.status ?? 1,
        r1.stdout,
        r1.stderr,
      ) as { rc: number | null; receipt?: Receipt };

      const receipt1 = outcome1.receipt;
      const names1 = readFileSync(ran, 'utf8').trim().split('\n').filter(Boolean);
      const uniqueNear1 = new Set(names1.filter(n => n.startsWith('near')));
      const count1 = (n: string) => names1.filter(x => x === n).length;
      const rerunOnMain = names1.filter(n => count1(n) !== 1);
      const late = receipt1?.selection?.late ?? [];

      const checks1 = {
        answered: outcome1.rc === 0 && receipt1?.verdict === 'GREEN',
        noPrFailures: JSON.stringify(receipt1?.failures) === '[]',
        cut: receipt1?.selection?.cut === true,
        totalOf24: receipt1?.selection?.of === 24,
        ranSubset: (receipt1?.selection?.tests ?? 0) >= 8 && (receipt1?.selection?.tests ?? 24) < 24,
        exactMeasuredCount: uniqueNear1.size === receipt1?.selection?.tests,
        remainingNamed: late.length > 0 && (receipt1?.selection?.tests ?? 0) + late.length === 24,
        onlyFailedRerunOnMain: JSON.stringify(rerunOnMain) === '["near01","near01"]',
      };
      ctx.recorder.event('candidate-budget-expired', checks1);

      const bad1 = Object.keys(checks1).filter(k => !checks1[k as keyof typeof checks1]);
      if (bad1.length) {
        return simWorldFailure(
          'cheap-check did not end in time with a measured receipt and main-only failure rerun',
          `${bad1.join(', ')} · receipt=${JSON.stringify(receipt1).slice(0, 400)}`,
        );
      }

      const store = liveDeskStore(stateRoot);
      noteWideCheck(store, stateRoot, simulationJob({ pr: '52129', head, main }), receipt1 ? { ...receipt1 } : undefined, Date.now());
      const due = wideCheckDue(stateRoot);
      if (due.length !== 1 || due[0]!.pr !== 52129 || due[0]!.tests !== receipt1!.selection!.tests || due[0]!.of !== 24 || JSON.stringify(due[0]!.late) !== JSON.stringify(late)) {
        return simWorldFailure(
          'wide-check-due ledger did not record remaining tests for handoff',
          JSON.stringify(due).slice(0, 400),
        );
      }

      // Resume only the remaining tests on another server (`only: near ...`)
      git('checkout', '-q', '--detach', '-f', head);
      writeFileSync(ran, '');
      const r2 = spawnSync(
        process.execPath,
        ['-e', cheapScript({ head, main, only: ['near', ...late].join(' ') }, { tests: ['always.test.ts'], timeoutSec: 60, perTestTimeoutSec: 60, affectedBudgetSec: 60 })],
        { cwd, env, encoding: 'utf8' },
      );
      const outcome2 = cheapResult(
        simulationJob({ pr: '52129', head, main, only: ['near', ...late].join(' ') }),
        r2.status ?? 1,
        r2.stdout,
        r2.stderr,
      ) as { rc: number | null; receipt?: Receipt; why?: string; outTail?: string };

      const names2 = readFileSync(ran, 'utf8').trim().split('\n').filter(Boolean);
      const uniqueNear2 = [...new Set(names2.filter(n => n.startsWith('near')))].sort();
      const expectedRemaining = late.map(f => f.replace(/\.test\.ts$/, '')).sort();
      const checks2 = {
        resumedAnswered: outcome2.rc === 0 && outcome2.receipt?.verdict === 'GREEN',
        onlyRemainingRan: JSON.stringify(uniqueNear2) === JSON.stringify(expectedRemaining),
        noAlreadyMeasuredRepeated: uniqueNear2.every(n => !uniqueNear1.has(n)),
      };
      ctx.recorder.event('resume-remaining-on-other-server', checks2);

      const bad2 = Object.keys(checks2).filter(k => !checks2[k as keyof typeof checks2]);
      if (bad2.length) {
        return simWorldFailure(
          'remaining tests did not resume cleanly on another server',
          `${bad2.join(', ')} · outcome2=${JSON.stringify(outcome2).slice(0, 400)} · ran=${JSON.stringify(uniqueNear2)} expected=${JSON.stringify(expectedRemaining)}`,
        );
      }

      ctx.recorder.event('simkit.metric', {
        tasks: 2,
        completed: 2,
        hints: 0,
        calls: 2,
        costUsd: 0,
        timeMs: Date.now() - startedAt,
      });
      return { ok: true as const };
    },
  },
];
