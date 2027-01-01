// MAIN-RECEIPT-SLOW-COMMAND-NAMED — A main receipt proof refusal names the slow git command at any position
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GitRun } from '../../../git-fs/smart-run.js';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { judgeCell } from '../../../judge-butler/done-when.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'MAIN-RECEIPT-SLOW-COMMAND-NAMED';
const pr = 1528;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id,
    title: 'A main receipt proof refusal names the slow git command at any position',
    async run(ctx) {
      const repo = join(ctx.universeRoot, 'repo');
      mkdirSync(repo, { recursive: true });
      const failures: string[] = [];
      const equal = (part: string, expected: unknown, observed: unknown) => {
        if (JSON.stringify(expected) !== JSON.stringify(observed)) {
          failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
        }
      };
      const immutableGit: GitRun = (args, opts) => {
        const r = spawnSync('git', ['-C', repo, ...args], {
          encoding: 'utf8',
          timeout: opts?.timeoutMs ?? 15_000,
          maxBuffer: 16 * 1024 * 1024,
        });
        return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
      };
      const run = (...args: string[]) => {
        const r = immutableGit(args);
        if (r.status !== 0) throw new Error(`fixture ${args[0]}: ${r.stderr}`);
        return r.stdout.trim();
      };
      const put = (path: string, source: string) => {
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), source);
      };
      const commit = (title: string) => {
        run('add', '.');
        run('commit', '-qm', title);
        return run('rev-parse', 'HEAD');
      };

      run('init', '-qb', 'main');
      run('config', 'user.name', 'SimKit');
      run('config', 'user.email', 'sim@example.invalid');
      put('package.json', '{"name":"slow-command-named"}');
      const files: string[] = [];
      for (let i = 0; i < 6; i++) {
        const path = `src/part-${i}.ts`;
        files.push(path);
        put(path, `export const base${i} = ${i};\n`);
      }
      commit('base');
      for (let i = 0; i < 6; i++) {
        put(`src/part-${i}.ts`, `export const base${i} = ${i};\nexport const added${i} = ${i + 1};\n`);
      }
      const landing = commit(id);
      put('src/other.ts', 'export const other = 2;\n');
      const measured = commit('later');

      const baseDeps: CollectorDeps = {
        merged: new Map([[pr, landing]]),
        landedHead: () => landing,
        prMeta: () => ({ head: landing, files, filesLanding: landing, title: id, body: `cell: ${id}` }),
        cells: [{ id }],
        receipt: () => ({
          pr,
          head: landing,
          measuredOn: measured,
          servers: ['one', 'two'],
          tests: [],
          scenes: [],
          dir: repo,
          focusedFiles: 1,
          focused: { exit: 0 },
        }),
        security: () => [],
        securityPostLand: () => true,
        mainReceiptBudget: { clock: () => 0, deadlineMs: 1_000_000 },
      };

      // U1: The second git command of a reading (`git diff --name-status ...`) does not return before the limit.
      let u1Now = 0;
      let u1Calls = 0;
      const u1Facts = collectPrFacts([pr], {
        ...baseDeps,
        cacheDir: join(ctx.universeRoot, 'u1-cache'),
        mainReceiptBudget: { clock: () => u1Now, deadlineMs: 1_000_000 },
        mainReceiptGit: (args, opts) => {
          u1Calls++;
          if (args[0] === 'diff' && args[1] === '--name-status') {
            u1Now += 90_000;
            return { status: null, stdout: '', stderr: 'timeout', timedOut: true };
          }
          u1Now += 5;
          return immutableGit(args, opts);
        },
      });
      const u1Check = u1Facts.get(pr)?.mainReceiptCheck;
      const u1Verdict = judgeCell({ id, status: 'yellow', evidence: `PR #${pr}` }, u1Facts);
      const expectedSecondCmd = `git diff --name-status -z -M ${landing}^1 ${landing}`;
      equal('U1/second command refused', false, u1Check?.accepted);
      equal('U1/second command reason', 'main-receipt-read-too-long', u1Check?.reason);
      equal('U1/second command named', expectedSecondCmd, u1Check?.accepted === false ? u1Check.detail : undefined);
      equal('U1/judge refusal names second command', true, u1Verdict.why.includes(expectedSecondCmd));

      // C1: A later git command (`git log ...`) using up the limit also names that command when earlier commands were fast.
      let c1Now = 0;
      let c1Calls = 0;
      const c1Facts = collectPrFacts([pr], {
        ...baseDeps,
        cacheDir: join(ctx.universeRoot, 'c1-cache'),
        mainReceiptBudget: { clock: () => c1Now, deadlineMs: 1_000_000 },
        mainReceiptGit: (args, opts) => {
          c1Calls++;
          if (args[0] === 'log') {
            c1Now += 90_000;
            return immutableGit(args, opts);
          }
          c1Now += 5;
          return immutableGit(args, opts);
        },
      });
      const c1Check = c1Facts.get(pr)?.mainReceiptCheck;
      const c1Verdict = judgeCell({ id, status: 'yellow', evidence: `PR #${pr}` }, c1Facts);
      equal('C1/third command refused', false, c1Check?.accepted);
      equal('C1/third command reason', 'main-receipt-read-too-long', c1Check?.reason);
      equal('C1/third command named', true, c1Check?.accepted === false && typeof c1Check.detail === 'string' && c1Check.detail.startsWith('git log '));
      equal('C1/judge refusal names third command', true, c1Verdict.why.includes('git log '));

      // E1: A reading that ends because many short commands used up the limit names no single command.
      let e1Now = 0;
      let e1Calls = 0;
      const e1Facts = collectPrFacts([pr], {
        ...baseDeps,
        cacheDir: join(ctx.universeRoot, 'e1-cache'),
        mainReceiptBudget: { clock: () => e1Now, deadlineMs: 1_000_000 },
        mainReceiptGit: (args, opts) => {
          e1Calls++;
          e1Now += 10_000;
          return immutableGit(args, opts);
        },
      });
      const e1Check = e1Facts.get(pr)?.mainReceiptCheck;
      const e1Verdict = judgeCell({ id, status: 'yellow', evidence: `PR #${pr}` }, e1Facts);
      equal('E1/many short commands refused', false, e1Check?.accepted);
      equal('E1/many short commands reason', 'main-receipt-read-too-long', e1Check?.reason);
      equal('E1/many short commands names no command', undefined, e1Check?.accepted === false ? e1Check.detail : undefined);
      equal('E1/judge refusal names no git command', false, e1Verdict.why.includes('git '));

      ctx.recorder.event('judge.main-receipt-slow-command-named', { u1Calls, c1Calls, e1Calls, failures });
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    },
  },
];
