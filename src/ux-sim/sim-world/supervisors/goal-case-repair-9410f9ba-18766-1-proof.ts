// GOAL-CASE-REPAIR-9410F9BA-18766-1-PROOF — Main typecheck lock is recoverable after owner termination while preserving mutual exclusion
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runMainTypecheckCycle } from '../../../../scripts/ci-typecheck-changed.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MODULE_PATH = resolve(import.meta.dir, '../../../../scripts/ci-typecheck-changed.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-9410F9BA-18766-1-PROOF',
    title: 'Main typecheck lock is recoverable after owner termination while preserving mutual exclusion',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'main-typecheck-lock-proof');
      mkdirSync(join(root, 'apps/pwa'), { recursive: true });
      mkdirSync(join(root, 'state'), { recursive: true });
      writeFileSync(join(root, 'apps/pwa/next-env.d.ts'), '// generated\n');
      const statePath = join(root, 'state', 'main-typecheck.json');
      const lockPath = `${statePath}.lock`;

      const spawnHolder = async (commit: string) => {
        const script = [
          `import { runMainTypecheckCycle } from ${JSON.stringify(MODULE_PATH)};`,
          `runMainTypecheckCycle({`,
          `  cwd: ${JSON.stringify(root)},`,
          `  statePath: ${JSON.stringify(statePath)},`,
          `  head: () => ${JSON.stringify(commit)},`,
          `  isHeadquarters: () => false,`,
          `  buildPwa: () => {`,
          `    console.log('LOCKED');`,
          // Keep the child alive holding the lock until the scene kills it.
          `    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);`,
          `    return { out: '', ran: true };`,
          `  },`,
          `  runTscCmd: () => ({ ran: true, out: '' }),`,
          `  log: () => {},`,
          `});`,
        ].join('\n');
        const child = spawn(process.execPath, ['-e', script], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
        await new Promise<void>((resolveReady, rejectReady) => {
          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (chunk: Buffer) => {
            stdout += chunk.toString('utf8');
            if (stdout.includes('LOCKED\n')) resolveReady();
          });
          child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
          child.once('exit', (code, signal) => rejectReady(new Error(`holder exited early: code=${code} signal=${signal} stderr=${stderr}`)));
        });
        return child;
      };

      const killAndWait = async (child: ReturnType<typeof spawn>) => {
        const exited = new Promise<void>((resolveExit) => { child.once('exit', () => resolveExit()); });
        child.kill('SIGKILL');
        await exited;
      };

      const runRecoverer = (commit: string) => new Promise<{ result: ReturnType<typeof runMainTypecheckCycle>; builds: number }>((resolveRun, rejectRun) => {
        const script = [
          `import { runMainTypecheckCycle } from ${JSON.stringify(MODULE_PATH)};`,
          `let builds = 0;`,
          `const result = runMainTypecheckCycle({`,
          `  cwd: ${JSON.stringify(root)},`,
          `  statePath: ${JSON.stringify(statePath)},`,
          `  head: () => ${JSON.stringify(commit)},`,
          `  isHeadquarters: () => false,`,
          `  buildPwa: () => {`,
          `    builds++;`,
          // Hold the lock briefly so a competing recovery process overlaps deterministically.
          `    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);`,
          `    return { out: '', ran: true };`,
          `  },`,
          `  runTscCmd: () => ({ ran: true, out: '' }),`,
          `  log: () => {},`,
          `});`,
          `console.log(JSON.stringify({ result, builds }));`,
        ].join('\n');
        const child = spawn(process.execPath, ['-e', script], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
        child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
        child.once('exit', (code) => {
          if (code !== 0) return rejectRun(new Error(`recoverer exited ${code}: ${stderr}`));
          resolveRun(JSON.parse(stdout.trim()) as { result: ReturnType<typeof runMainTypecheckCycle>; builds: number });
        });
      });

      try {
        // W1: Live holder blocks concurrent cycle without running build and keeps live lock intact.
        const holder1 = await spawnHolder('1'.repeat(40));
        let liveBuilds = 0;
        const concurrent = runMainTypecheckCycle({
          cwd: root, statePath, head: () => '2'.repeat(40), isHeadquarters: () => false,
          buildPwa: () => { liveBuilds++; return { out: '', ran: true }; },
          runTscCmd: () => ({ ran: true, out: '' }), log: () => {},
        });
        if (concurrent.status !== 'unmeasured' || concurrent.reason !== 'cycle-in-progress' || liveBuilds !== 0 || !existsSync(lockPath)) {
          await killAndWait(holder1);
          return simWorldFailure(JSON.stringify({ concurrent, liveBuilds }), 'W1 failed: live lock must block concurrent cycle');
        }
        const liveOwner = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: number };
        if (liveOwner.pid !== holder1.pid) {
          await killAndWait(holder1);
          return simWorldFailure(JSON.stringify({ liveOwner, pid: holder1.pid }), 'W1 failed: live lock owner pid mismatch');
        }

        // C1: Killed owner leaves stale lock; subsequent cycle reclaims it and makes progress.
        await killAndWait(holder1);
        if (!existsSync(lockPath)) return simWorldFailure('missing stale lock', 'Expected stale lock after SIGKILL');
        let c1Builds = 0;
        const recovered = runMainTypecheckCycle({
          cwd: root, statePath, head: () => '2'.repeat(40), isHeadquarters: () => false,
          buildPwa: () => { c1Builds++; return { out: '', ran: true }; },
          runTscCmd: () => ({ ran: true, out: '' }), log: () => {},
        });
        if (recovered.status !== 'pass' || c1Builds !== 1 || existsSync(lockPath)) {
          return simWorldFailure(JSON.stringify({ recovered, c1Builds }), 'C1 failed: stale lock must be reclaimed after dead owner');
        }

        // W4: Same-commit reuse after recovery.
        let reuseBuilds = 0;
        const reused = runMainTypecheckCycle({
          cwd: root, statePath, head: () => '2'.repeat(40), isHeadquarters: () => false,
          buildPwa: () => { reuseBuilds++; return { out: '', ran: true }; },
          runTscCmd: () => ({ ran: true, out: '' }), log: () => {},
        });
        if (reused.reused !== true || reused.status !== 'pass' || reuseBuilds !== 0 || existsSync(lockPath)) {
          return simWorldFailure(JSON.stringify({ reused, reuseBuilds }), 'W4 failed: same-commit reuse must preserve behavior');
        }

        // W2: Competing recovery attempts on a stale lock allow only one process to reclaim and run.
        const holder2 = await spawnHolder('3'.repeat(40));
        await killAndWait(holder2);
        writeFileSync(`${lockPath}.reclaim`, JSON.stringify({ pid: process.pid, host: 'reclaim-holder', token: 'active-reclaim', startedAt: new Date().toISOString() }));
        let reclaimBlockedBuilds = 0;
        const reclaimBlocked = runMainTypecheckCycle({
          cwd: root, statePath, head: () => '4'.repeat(40), isHeadquarters: () => false,
          buildPwa: () => { reclaimBlockedBuilds++; return { out: '', ran: true }; },
          runTscCmd: () => ({ ran: true, out: '' }), log: () => {},
        });
        if (reclaimBlocked.status !== 'unmeasured' || reclaimBlocked.reason !== 'cycle-in-progress' || reclaimBlockedBuilds !== 0 || !existsSync(lockPath)) {
          return simWorldFailure(JSON.stringify({ reclaimBlocked, reclaimBlockedBuilds }), 'W2 failed: active reclaim must block competing recovery');
        }
        rmSync(`${lockPath}.reclaim`, { force: true });
        const [r1, r2] = await Promise.all([runRecoverer('4'.repeat(40)), runRecoverer('4'.repeat(40))]);
        const winners = [r1, r2].filter((r) => r.result.status === 'pass');
        const losers = [r1, r2].filter((r) => r.result.status === 'unmeasured');
        if (winners.length !== 1 || winners[0]!.builds !== 1 || losers.length !== 1 || losers[0]!.builds !== 0 || losers[0]!.result.reason !== 'cycle-in-progress' || existsSync(lockPath) || existsSync(`${lockPath}.reclaim`)) {
          return simWorldFailure(JSON.stringify({ r1, r2 }), 'W2 failed: competing recovery must allow exactly one winner');
        }

        // W3: Malformed, cross-host, and lock I/O errors remain fail-closed.
        for (const content of ['occupied', '', '{broken', JSON.stringify({ pid: 999999, host: 'other-host.invalid', token: 't', startedAt: '2026-01-01T00:00:00Z' })]) {
          writeFileSync(lockPath, content);
          let badBuilds = 0;
          const bad = runMainTypecheckCycle({
            cwd: root, statePath, host: 'local-host', head: () => '5'.repeat(40), isHeadquarters: () => false,
            buildPwa: () => { badBuilds++; return { out: '', ran: true }; }, log: () => {},
          });
          if (bad.status !== 'unmeasured' || bad.reason !== 'cycle-in-progress' || badBuilds !== 0 || readFileSync(lockPath, 'utf8') !== content) {
            return simWorldFailure(JSON.stringify({ content, bad, badBuilds }), 'W3 failed: malformed/ambiguous lock must remain fail-closed');
          }
        }
        rmSync(lockPath, { force: true });

        mkdirSync(lockPath, { recursive: true });
        let ioBuilds = 0;
        const ioErr = runMainTypecheckCycle({
          cwd: root, statePath, head: () => '6'.repeat(40), isHeadquarters: () => false,
          buildPwa: () => { ioBuilds++; return { out: '', ran: true }; }, log: () => {},
        });
        if (ioErr.status !== 'unmeasured' || !ioErr.reason?.startsWith('unable-to-measure:') || ioBuilds !== 0) {
          return simWorldFailure(JSON.stringify({ ioErr, ioBuilds }), 'W3 failed: lock I/O error must remain fail-closed');
        }
        rmSync(lockPath, { recursive: true, force: true });

        // W4: Ledger I/O error is not reported as a successful measurement.
        writeFileSync(statePath, '{"schema":1,');
        let ledgerBuilds = 0;
        const ledgerErr = runMainTypecheckCycle({
          cwd: root, statePath, head: () => '7'.repeat(40), isHeadquarters: () => false,
          buildPwa: () => { ledgerBuilds++; return { out: '', ran: true }; }, log: () => {},
        });
        if (ledgerErr.status !== 'unmeasured' || !ledgerErr.reason?.startsWith('unable-to-measure:') || ledgerBuilds !== 0 || existsSync(lockPath)) {
          return simWorldFailure(JSON.stringify({ ledgerErr, ledgerBuilds }), 'W4 failed: ledger I/O error must remain unmeasured');
        }

        ctx.recorder.event('main.typecheck.lock.recovery', { recovered: recovered.status, reused: reused.reused, winners: winners.length });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), 'Proof scene could not complete');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
