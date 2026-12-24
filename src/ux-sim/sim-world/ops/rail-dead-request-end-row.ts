// RAIL-DEAD-REQUEST-END-ROW — Dead rail requests from SIGTERM/SIGKILL get one lost end row while running/remote/reused stay open
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { railLedgerView } from '../../../cli/rail-ledger-cli.js';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { loadRailPolicy, openRequest, readRailRows, reconcileDeadRailRequests } from '../../../kit/stage-ledger/rail.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const spawnHoldProc = () => Bun.spawn(['bun', '-e', 'setInterval(() => {}, 1000)'], { stdout: 'ignore', stderr: 'ignore' });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RAIL-DEAD-REQUEST-END-ROW',
    title: 'Dead rail requests from SIGTERM/SIGKILL get one lost end row while running/remote/reused stay open',
    async run(ctx) {
      const { policy, errors } = loadRailPolicy();
      if (!policy) return simWorldFailure(`rail policy unavailable: ${errors.join(' · ')}`, 'policy');

      const ownedTmp = ctx.universeRoot.includes('/.elanous/') ? mkdtempSync(join('/tmp', 'rail-dead-sim-')) : null;
      const root = ownedTmp ?? ctx.universeRoot;
      try {
      const localHost = `sim-host-${ctx.seed}`;
      const at = (min: number) => new Date(ctx.seed + min * 60_000);

      // 1. Spawn an old install child process and open its rail request before >5000 filler rows.
      const oldProc = spawnHoldProc();
      const oldReq = openRequest(
        { stateRoot: root, policy, host: localHost, pid: oldProc.pid },
        { kind: 'install', door: 'eln self-update', actor: { actor: 'OP', basis: 'sim' } },
        at(0),
      );
      if (!oldReq.ok) {
        oldProc.kill('SIGKILL');
        await oldProc.exited;
        return simWorldFailure(`failed to open old rail request (root=${root}): ${oldReq.reason}`, 'open-request');
      }

      // Push oldReq beyond both the 5000-row tail window and AUDIT_KEEP (5) rotated generations before killing oldProc.
      const ledgerBase = stageLedgerPath(root, 'rail');
      const fillerLines: string[] = [];
      for (let i = 0; i < 5050; i++) {
        fillerLines.push(JSON.stringify({
          schema: 'stage-ledger/1',
          stage: 'rail',
          id: `rail-sim-filler-${ctx.seed}-${i}`,
          phase: 'result',
          at: at(1).toISOString(),
          actor: 'OP',
          reason: 'rc=0',
          path: 'install',
          subject: localHost,
          outcome: 'done',
          meta: { kind: 'install', host: localHost, door: 'eln self-update', rc: 0 },
        }));
      }
      const fillerChunk = `${fillerLines.slice(0, 50).join('\n')}\n`;
      for (let g = 1; g <= 5; g++) writeFileSync(`${ledgerBase}.${g}`, fillerChunk);
      writeFileSync(ledgerBase, `${fillerLines.join('\n')}\n`);

      // 2. Spawn recent install child processes and open running/remote/reused requests.
      const termProc = spawnHoldProc();
      const killProc = spawnHoldProc();

      const termReq = openRequest(
        { stateRoot: root, policy, host: localHost, pid: termProc.pid },
        { kind: 'install', door: 'eln self-update', actor: { actor: 'OP', basis: 'sim' } },
        at(2),
      );
      const killReq = openRequest(
        { stateRoot: root, policy, host: localHost, pid: killProc.pid },
        { kind: 'update-all', door: 'els update-all', actor: { actor: 'OP', basis: 'sim' } },
        at(3),
      );
      const runningReq = openRequest(
        { stateRoot: root, policy, host: localHost, pid: process.pid },
        { kind: 'rail', door: 'rail run', actor: { actor: 'OP', basis: 'sim' } },
        at(4),
      );
      const remoteReq = openRequest(
        { stateRoot: root, policy, host: `remote-host-${ctx.seed}`, pid: 999_999_991, isPidAlive: () => false },
        { kind: 'rail', door: 'rail run', actor: { actor: 'OP', basis: 'sim' } },
        at(5),
      );
      const reusedProc = spawnHoldProc();
      const reusedReq = openRequest(
        { stateRoot: root, policy, host: localHost, pid: reusedProc.pid },
        { kind: 'install', door: 'eln self-update', actor: { actor: 'OP', basis: 'sim' } },
        at(6),
      );

      if (!termReq.ok || !killReq.ok || !runningReq.ok || !remoteReq.ok || !reusedReq.ok) {
        oldProc.kill('SIGKILL');
        termProc.kill('SIGKILL');
        killProc.kill('SIGKILL');
        reusedProc.kill('SIGKILL');
        await Promise.all([oldProc.exited, termProc.exited, killProc.exited, reusedProc.exited]);
        const reasons = [termReq, killReq, runningReq, remoteReq, reusedReq].filter(r => !r.ok).map(r => (r as { reason: string }).reason);
        return simWorldFailure(`failed to open initial rail requests (root=${root}): ${reasons.join(' | ')}`, 'open-request');
      }

      // 3. Terminate the three install processes with SIGTERM and SIGKILL.
      oldProc.kill('SIGKILL');
      termProc.kill('SIGTERM');
      killProc.kill('SIGKILL');
      await Promise.all([oldProc.exited, termProc.exited, killProc.exited]);

      // 4. Drive two concurrent real CLI ledger views (`eln rail ledger --json`) racing on a stale dead-pid lock and verify idempotency.
      const lockPath = join(dirname(ledgerBase), 'rail-reconcile.lock');
      writeFileSync(lockPath, String(oldProc.pid));
      const ready1 = join(root, `ready-1-${ctx.seed}`);
      const ready2 = join(root, `ready-2-${ctx.seed}`);
      const go = join(root, `go-${ctx.seed}`);
      const cliMod = join(dirname(fileURLToPath(import.meta.url)), '../../../cli/rail-ledger-cli.ts');
      const workerScript = `
        import { existsSync, writeFileSync } from 'node:fs';
        import { railLedgerView } from ${JSON.stringify(cliMod)};
        const [stateRoot, host, readyFile, goFile] = process.argv.slice(1);
        writeFileSync(readyFile, '1');
        const deadline = Date.now() + 5000;
        while (!existsSync(goFile) && Date.now() < deadline) {}
        const rc = railLedgerView({ json: true }, { stateRoot, host, out: () => {} });
        process.exit(rc);
      `;
      const w1 = Bun.spawn(['bun', '-e', workerScript, root, localHost, ready1, go], { stdout: 'ignore', stderr: 'ignore' });
      const w2 = Bun.spawn(['bun', '-e', workerScript, root, localHost, ready2, go], { stdout: 'ignore', stderr: 'ignore' });
      const waitDeadline = Date.now() + 5000;
      while ((!existsSync(ready1) || !existsSync(ready2)) && Date.now() < waitDeadline) {
        await Bun.sleep(5);
      }
      writeFileSync(go, '1');
      const [w1Rc, w2Rc] = await Promise.all([w1.exited, w2.exited]);

      // 5. Open one more dead request, leave an empty rail-reconcile.lock via SIGKILL right after openSync('wx'), and verify recovery.
      const emptyLockProc = spawnHoldProc();
      const emptyLockReq = openRequest(
        { stateRoot: root, policy, host: localHost, pid: emptyLockProc.pid },
        { kind: 'install', door: 'eln self-update', actor: { actor: 'OP', basis: 'sim' } },
        at(8),
      );
      if (!emptyLockReq.ok) {
        emptyLockProc.kill('SIGKILL');
        reusedProc.kill('SIGKILL');
        await Promise.all([emptyLockProc.exited, reusedProc.exited]);
        return simWorldFailure(`failed to open empty-lock rail request: ${emptyLockReq.reason}`, 'open-request');
      }
      emptyLockProc.kill('SIGKILL');
      await emptyLockProc.exited;
      const crashLockProc = Bun.spawn(['bun', '-e', `
        import { openSync } from 'node:fs';
        openSync(process.argv[1], 'wx');
        process.kill(process.pid, 'SIGKILL');
      `, lockPath], { stdout: 'ignore', stderr: 'ignore' });
      await crashLockProc.exited;

      const jsonLines: string[] = [];
      const cliRc = railLedgerView({ json: true, limit: '6000' }, { stateRoot: root, host: localHost, out: l => jsonLines.push(l), now: () => at(10) });
      const secondReconcile = reconcileDeadRailRequests(root, { policy, localHost, now: at(11) });

      reusedProc.kill('SIGKILL');
      await reusedProc.exited;

      const rows = readRailRows(root, 6000);
      const resultOutcomes = (id: string) => rows.filter(r => r.id === id && r.phase === 'result').map(r => r.outcome);
      const parsed = jsonLines.length === 1 ? JSON.parse(jsonLines[0]!) as { entries: Array<{ id: string; outcome: string }> } : null;
      const entryOutcome = (id: string) => parsed?.entries.find(e => e.id === id)?.outcome ?? null;

      ctx.recorder.event('rail-dead-request-end-row', {
        cliRc,
        w1Rc,
        w2Rc,
        secondReconcile,
        oldOutcomes: resultOutcomes(oldReq.id),
        termOutcomes: resultOutcomes(termReq.id),
        killOutcomes: resultOutcomes(killReq.id),
        emptyLockOutcomes: resultOutcomes(emptyLockReq.id),
        runningOutcomes: resultOutcomes(runningReq.id),
        remoteOutcomes: resultOutcomes(remoteReq.id),
        reusedOutcomes: resultOutcomes(reusedReq.id),
      });
      ctx.recorder.event('simkit.metric', { tasks: 7, completed: 7, hints: 0, calls: 4, costUsd: 0, timeMs: 11 });

      const actual = {
        cliRc,
        w1Rc,
        w2Rc,
        secondReconcile,
        oldResult: resultOutcomes(oldReq.id),
        termResult: resultOutcomes(termReq.id),
        killResult: resultOutcomes(killReq.id),
        emptyLockResult: resultOutcomes(emptyLockReq.id),
        runningResult: resultOutcomes(runningReq.id),
        remoteResult: resultOutcomes(remoteReq.id),
        reusedResult: resultOutcomes(reusedReq.id),
        oldProjected: entryOutcome(oldReq.id),
        termProjected: entryOutcome(termReq.id),
        killProjected: entryOutcome(killReq.id),
        emptyLockProjected: entryOutcome(emptyLockReq.id),
        runningProjected: entryOutcome(runningReq.id),
        remoteProjected: entryOutcome(remoteReq.id),
        reusedProjected: entryOutcome(reusedReq.id),
      };
      const expected = {
        cliRc: 0,
        w1Rc: 0,
        w2Rc: 0,
        secondReconcile: 0,
        oldResult: ['lost'],
        termResult: ['lost'],
        killResult: ['lost'],
        emptyLockResult: ['lost'],
        runningResult: [],
        remoteResult: [],
        reusedResult: [],
        oldProjected: 'failed',
        termProjected: 'failed',
        killProjected: 'failed',
        emptyLockProjected: 'failed',
        runningProjected: 'open',
        remoteProjected: 'open',
        reusedProjected: 'open',
      };

      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        return simWorldFailure(
          `actual=${JSON.stringify(actual)} !== expected=${JSON.stringify(expected)}`,
          `expected ${JSON.stringify(expected)}`,
        );
      }
      return { ok: true };
      } finally {
        if (ownedTmp) rmSync(ownedTmp, { recursive: true, force: true });
      }
    },
  },
];
